#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Helpers for building the unsigned macOS Arsegramm.app / Arsegramm.dmg on Windows.

All heavy lifting is done by pure Python + tools/openmacdisk (HFS+ / UDIF writer):
  extract  - unpack an Electron darwin zip, keeping Unix modes and recording symlinks
             (Windows has no real symlinks here, so links are stored as placeholder files
             with the link target as content and restored as HFS+ symlinks in the DMG);
  merge    - build a universal (x86_64 + arm64) .app by turning every thin Mach-O into
             a fat Mach-O (classic 32-bit fat header);
  dmg      - build an HFS+ compressed DMG from the .app with correct POSIX modes/symlinks;
  plist    - patch Info.plist;
  inspect  - verify the resulting .app (architectures, symlinks, key files);
  verify   - verify the resulting DMG image.

Usage:
  python tools/macos_pack.py extract <zip> <dest_dir> <manifest.json>
  python tools/macos_pack.py merge <x64.app> <arm64.app> <out.app>
  python tools/macos_pack.py dmg <app_dir> <manifest.json> <out.dmg> [volume_name]
  python tools/macos_pack.py plist <Info.plist> <version> <app_name> <bundle_id> <icon_file>
  python tools/macos_pack.py inspect <app_dir> <manifest.json>
  python tools/macos_pack.py verify <dmg>
"""
from __future__ import annotations

import filecmp
import json
import os
import plistlib
import shutil
import stat
import struct
import sys
import zipfile

HERE = os.path.dirname(os.path.abspath(__file__))
if HERE not in sys.path:
    sys.path.insert(0, HERE)

MH_MAGICS = {
    b'\xfe\xed\xfa\xce', b'\xfe\xed\xfa\xcf',
    b'\xce\xfa\xed\xfe', b'\xcf\xfa\xed\xfe',
}
FAT_MAGIC = 0xcafebabe
FAT_CIGAM = 0xbebafeca
CPU_ARM64 = 0x0100000c
CPU_X86_64 = 0x01000007


# --------------------------------------------------------------------------- extract
def _top_component(names):
    tops = {n.replace('\\', '/').split('/')[0] for n in names if n.strip('/')}
    apps = sorted(t for t in tops if t.endswith('.app'))
    if len(apps) != 1:
        raise SystemExit('unexpected zip layout, top-level entries: %r' % sorted(tops)[:10])
    return apps[0]


def cmd_extract(zip_path, dest, manifest_path):
    if os.path.exists(dest):
        shutil.rmtree(dest)
    os.makedirs(dest, exist_ok=True)
    links = {}
    modes = {}
    with zipfile.ZipFile(zip_path) as z:
        names = z.namelist()
        top = _top_component(names)
        for info in z.infolist():
            name = info.filename.replace('\\', '/')
            if not name or name.endswith('/'):
                continue
            out_path = os.path.join(dest, *name.split('/'))
            os.makedirs(os.path.dirname(out_path), exist_ok=True)
            data = z.read(info)
            with open(out_path, 'wb') as f:
                f.write(data)
            unix_mode = (info.external_attr >> 16) & 0xFFFF
            rel = name[len(top) + 1:] if name.startswith(top + '/') else name
            if stat.S_ISLNK(unix_mode):
                links[rel] = data.decode('utf-8')
            else:
                modes[rel] = unix_mode & 0o777
    manifest = {'app_name': top, 'symlinks': links, 'modes': modes}
    with open(manifest_path, 'w', encoding='utf-8') as f:
        json.dump(manifest, f, ensure_ascii=False, indent=1)
    print('extracted %s -> %s (%d symlinks)' % (zip_path, dest, len(links)))


# --------------------------------------------------------------------------- Mach-O
def thin_info(path):
    """Return (cputype, cpusubtype) for a thin Mach-O file, else None."""
    try:
        with open(path, 'rb') as f:
            head = f.read(32)
    except OSError:
        return None
    if len(head) < 28 or head[:4] not in MH_MAGICS:
        return None
    magic = head[:4]
    endian = '<' if magic in (b'\xcf\xfa\xed\xfe', b'\xce\xfa\xed\xfe') else '>'
    cputype, cpusubtype = struct.unpack_from(endian + 'II', head, 4)
    return cputype, cpusubtype


def fat_archs(path):
    """Return list of cputypes for a fat Mach-O, else None."""
    try:
        with open(path, 'rb') as f:
            head = f.read(8)
            if len(head) < 8:
                return None
            magic_be = struct.unpack('>I', head[:4])[0]
            if magic_be != FAT_MAGIC:
                return None
            n = struct.unpack('>I', head[4:8])[0]
            if n > 16:
                return None
            archs = []
            for _ in range(n):
                e = f.read(20)
                if len(e) < 20:
                    return None
                cpu = struct.unpack('>I', e[:4])[0]
                archs.append(cpu)
            return archs
    except OSError:
        return None


def make_fat(slices):
    """slices: [(cputype, cpusubtype, bytes, align_pow2), ...] -> fat Mach-O bytes."""
    slices = sorted(slices, key=lambda s: s[0])
    n = len(slices)
    header_size = 8 + 20 * n
    offset = header_size
    table = []
    blobs = []
    for cpu, sub, data, align in slices:
        a = 1 << align
        offset = (offset + a - 1) & ~(a - 1)
        table.append((cpu, sub, offset, len(data), align))
        blobs.append((offset, data))
        offset += len(data)
    out = bytearray(offset)
    struct.pack_into('>II', out, 0, FAT_MAGIC, n)
    for i, (cpu, sub, off, size, align) in enumerate(table):
        struct.pack_into('>IIIII', out, 8 + i * 20, cpu, sub, off, size, align)
    for off, data in blobs:
        out[off:off + len(data)] = data
    return bytes(out)


def cmd_merge(x64_app, arm64_app, out_app):
    x64_app = os.path.abspath(x64_app)
    arm64_app = os.path.abspath(arm64_app)
    if os.path.exists(out_app):
        shutil.rmtree(out_app)
    shutil.copytree(arm64_app, out_app)
    merged = []
    identical_macho = 0
    mismatches = []
    only_x64 = []
    for root, _dirs, files in os.walk(x64_app):
        for fn in files:
            src = os.path.join(root, fn)
            rel = os.path.relpath(src, x64_app).replace('\\', '/')
            dst = os.path.join(out_app, *rel.split('/'))
            if not os.path.exists(dst):
                only_x64.append(rel)
                os.makedirs(os.path.dirname(dst), exist_ok=True)
                shutil.copy2(src, dst)
                continue
            i64 = thin_info(src)
            ia = thin_info(dst)
            if i64 and ia:
                if i64[0] == ia[0]:
                    identical_macho += 1
                    continue
                if {i64[0], ia[0]} != {CPU_ARM64, CPU_X86_64}:
                    mismatches.append(rel + ' (unexpected cputypes %x/%x)' % (i64[0], ia[0]))
                    continue
                with open(src, 'rb') as f:
                    d64 = f.read()
                with open(dst, 'rb') as f:
                    da = f.read()
                slices = [
                    (ia[0], ia[1], da, 14 if ia[0] == CPU_ARM64 else 12),
                    (i64[0], i64[1], d64, 14 if i64[0] == CPU_ARM64 else 12),
                ]
                fat = make_fat(slices)
                with open(dst, 'wb') as f:
                    f.write(fat)
                merged.append(rel)
            else:
                if (i64 is None) != (ia is None):
                    mismatches.append(rel + ' (Mach-O in only one architecture)')
                elif not filecmp.cmp(src, dst, shallow=False):
                    mismatches.append(rel + ' (non-binary files differ)')
    # verify every Mach-O in the result is fat with both architectures
    thin_left = []
    fat_count = 0
    for root, _dirs, files in os.walk(out_app):
        for fn in files:
            full = os.path.join(root, fn)
            rel = os.path.relpath(full, out_app).replace('\\', '/')
            archs = fat_archs(full)
            if archs is not None:
                if set(archs) != {CPU_ARM64, CPU_X86_64}:
                    mismatches.append(rel + ' (fat archs %r)' % archs)
                else:
                    fat_count += 1
            elif thin_info(full) is not None:
                thin_left.append(rel)
    print('merged %d thin Mach-O files into universal binaries' % len(merged))
    print('universal Mach-O files: %d; identical thin duplicates: %d; thin left: %d; x64-only files: %d'
          % (fat_count, identical_macho, len(thin_left), len(only_x64)))
    if thin_left:
        print('THIN LEFT: ' + ', '.join(thin_left[:20]))
    if mismatches:
        print('MISMATCHES:')
        for m in mismatches[:40]:
            print('  - ' + m)
        raise SystemExit(2)
    if thin_left:
        raise SystemExit(3)


# --------------------------------------------------------------------------- Info.plist
def cmd_plist(plist_path, version, app_name, bundle_id, icon_file):
    with open(plist_path, 'rb') as f:
        pl = plistlib.load(f)
    pl['CFBundleExecutable'] = app_name
    pl['CFBundleName'] = app_name
    pl['CFBundleDisplayName'] = app_name
    pl['CFBundleIdentifier'] = bundle_id
    pl['CFBundleShortVersionString'] = version
    pl['CFBundleVersion'] = version
    pl['CFBundleIconFile'] = icon_file
    pl['CFBundleTypeRole'] = 'Editor'
    pl['LSApplicationCategoryType'] = 'public.app-category.social-networking'
    pl['NSHumanReadableCopyright'] = 'Copyright (c) 2026 Arsegramm'
    pl['NSHighResolutionCapable'] = True
    # The stock Electron Info.plist lists the integrity hash of default_app.asar, which is
    # removed from Arsegramm.app. Drop the stale reference so nothing validates a missing file.
    pl.pop('ElectronAsarIntegrity', None)
    with open(plist_path, 'wb') as f:
        plistlib.dump(pl, f, fmt=plistlib.FMT_XML, sort_keys=False)
    print('patched %s (%s %s / %s)' % (plist_path, app_name, version, bundle_id))


# --------------------------------------------------------------------------- DMG
def cmd_dmg(app_dir, manifest_path, out_dmg, volume_name='Arsegramm'):
    from openmacdisk.writer import Entry, create_dmg
    app_dir = os.path.abspath(app_dir)
    app_name = os.path.basename(app_dir.rstrip('\\/'))
    with open(manifest_path, encoding='utf-8') as f:
        manifest = json.load(f)
    links = manifest.get('symlinks', {})
    modes = manifest.get('modes', {})

    entries = [Entry(path=app_name, is_dir=True, mode=0o040755)]
    for root, dirs, files in os.walk(app_dir):
        rel_root = os.path.relpath(root, app_dir).replace('\\', '/')
        prefix = app_name if rel_root == '.' else app_name + '/' + rel_root
        for d in sorted(dirs):
            entries.append(Entry(path=prefix + '/' + d, is_dir=True, mode=0o040755))
        for fn in sorted(files):
            full = os.path.join(root, fn)
            sub = ('' if rel_root == '.' else rel_root + '/') + fn
            vol_path = app_name + '/' + sub
            if sub in links:
                data = links[sub].encode('utf-8')
                entries.append(Entry(path=vol_path, is_dir=False, size=len(data), data=data, mode=0o120777))
                continue
            zip_mode = modes.get(sub, 0) & 0o777
            if zip_mode & 0o111:
                fmode = 0o100755
            elif sub.startswith('Contents/MacOS/') or sub.endswith(('.dylib', '.node')):
                fmode = 0o100755
            elif thin_info(full) is not None or fat_archs(full) is not None:
                fmode = 0o100755
            else:
                fmode = 0o100644
            entries.append(Entry(path=vol_path, is_dir=False, size=os.path.getsize(full), src=full, mode=fmode))

    readme = (
        'Arsegramm 4.3.0 for macOS\r\n'
        '===========================\r\n\r\n'
        'Drag Arsegramm.app to Applications. The app is universal: Apple Silicon (arm64) and Intel (x86_64).\r\n'
        'It starts its own local Arsegramm server inside the app (Node.js is not required).\r\n\r\n'
        'The build is NOT signed or notarized (it was assembled on Windows).\r\n'
        'If macOS says the app is damaged or cannot be opened, run in Terminal:\r\n'
        '  xattr -dr com.apple.quarantine /Applications/Arsegramm.app\r\n'
        '  codesign --force --deep --sign - /Applications/Arsegramm.app\r\n'
        'User data: ~/Library/Application Support/Arsegramm/server-data\r\n'
    ).encode('utf-8')
    entries.append(Entry(path='ReadMe.txt', is_dir=False, size=len(readme), data=readme, mode=0o100644))

    os.makedirs(os.path.dirname(os.path.abspath(out_dmg)), exist_ok=True)
    size = create_dmg(out_dmg, entries, volume_name, True)
    print('DMG created: %s (%d entries, %.2f MiB)' % (out_dmg, len(entries), size / 1048576.0))


def cmd_inspect(app_dir, manifest_path):
    with open(manifest_path, encoding='utf-8') as f:
        manifest = json.load(f)
    links = manifest.get('symlinks', {})
    total_files = 0
    total_bytes = 0
    thin = []
    fat = []
    wrong_links = []
    for root, _dirs, files in os.walk(app_dir):
        for fn in files:
            full = os.path.join(root, fn)
            rel = os.path.relpath(full, app_dir).replace('\\', '/')
            total_files += 1
            total_bytes += os.path.getsize(full)
            archs = fat_archs(full)
            if archs is not None:
                fat.append((rel, archs))
            elif thin_info(full) is not None:
                thin.append(rel)
            if rel in links:
                with open(full, 'rb') as f:
                    if f.read().decode('utf-8', 'replace') != links[rel]:
                        wrong_links.append(rel)
    missing_links = [p for p in links if not os.path.exists(os.path.join(app_dir, *p.split('/')))]
    bad_fat = [rel for rel, archs in fat if set(archs) != {CPU_ARM64, CPU_X86_64}]
    print(json.dumps({
        'app_dir': app_dir,
        'files': total_files,
        'bytes': total_bytes,
        'fat_macho': len(fat),
        'thin_macho': thin,
        'bad_fat': bad_fat,
        'symlinks_expected': len(links),
        'symlinks_missing': missing_links,
        'symlinks_wrong': wrong_links,
        'info_plist': os.path.exists(os.path.join(app_dir, 'Contents', 'Info.plist')),
        'app_asar': os.path.exists(os.path.join(app_dir, 'Contents', 'Resources', 'app.asar')),
        'embedded_server': os.path.exists(os.path.join(app_dir, 'Contents', 'Resources', 'server', 'server.js')),
        'main_binary': os.path.exists(os.path.join(app_dir, 'Contents', 'MacOS', 'Arsegramm')),
    }, ensure_ascii=False, indent=1))


def cmd_checkdmg(dmg_path, manifest_path, version=None):
    """Open the finished DMG through openmacdisk, validate HFS+ contents, symlinks and Mach-O slices."""
    from openmacdisk.image import Disk
    with open(manifest_path, encoding='utf-8') as f:
        manifest = json.load(f)
    links = manifest.get('symlinks', {})
    app = manifest.get('app_name') or 'Arsegramm.app'
    d = Disk(dmg_path)
    try:
        hfs = [v for v in d.volumes if str(v.get('fs', '')).upper().startswith('HFS')]
        if not hfs:
            raise SystemExit('checkdmg: no HFS+ volume in ' + dmg_path)
        vol = hfs[0]['volume']
        root_names = sorted(n.name for n in vol.root.children)
        required = [
            'Contents/Info.plist', 'Contents/MacOS/Arsegramm', 'Contents/Resources/app.asar',
            'Contents/Resources/arsegramm.icns', 'Contents/Resources/server/server.js',
        ]
        missing = [p for p in required if vol.find(app + '/' + p) is None]
        if 'ReadMe.txt' not in root_names:
            missing.append('ReadMe.txt')

        link_missing = []
        link_wrong = []
        for rel, target in links.items():
            node = vol.find(app + '/' + rel)
            if node is None:
                link_missing.append(rel)
                continue
            try:
                data = vol.read_file(node).decode('utf-8', 'replace')
            except Exception as e:
                data = '<error %s>' % e
            if data != target:
                link_wrong.append(rel + ' -> ' + data[:80])

        thin = []
        fat = []
        files = 0
        for node in vol.walk():
            if node.kind != 'file':
                continue
            files += 1
            try:
                head = vol.read_file(node, 64)
            except Exception:
                continue
            if len(head) >= 4 and head[:4] in MH_MAGICS:
                thin.append(node.path)
            elif len(head) >= 8 and struct.unpack('>I', head[:4])[0] == FAT_MAGIC:
                n = struct.unpack('>I', head[4:8])[0]
                if n <= 16 and len(head) >= 8 + 20 * n:
                    cpus = sorted(struct.unpack('>I', head[8 + i * 20:12 + i * 20])[0] for i in range(n))
                    if cpus != [CPU_X86_64, CPU_ARM64]:
                        thin.append(node.path + ' (fat with %r)' % cpus)
                    else:
                        fat.append(node.path)
                else:
                    thin.append(node.path + ' (bad fat header)')
        info_node = vol.find(app + '/Contents/Info.plist')
        info_version = ''
        info_name = ''
        if info_node is not None:
            try:
                pl = plistlib.loads(vol.read_file(info_node))
                info_version = str(pl.get('CFBundleShortVersionString', ''))
                info_name = str(pl.get('CFBundleName', ''))
            except Exception as e:
                info_version = '<unreadable: %s>' % e
        expected_version = version or '4.3.0'
        out = {
            'dmg': dmg_path,
            'volume': hfs[0].get('name'),
            'hfs_fs': hfs[0].get('fs'),
            'root_children': root_names,
            'files': files,
            'missing': missing,
            'symlinks_expected': len(links),
            'symlinks_missing': link_missing,
            'symlinks_wrong': link_wrong,
            'macho_fat': len(fat),
            'macho_thin_or_bad': thin,
            'info_name': info_name,
            'info_version': info_version,
        }
        print(json.dumps(out, ensure_ascii=False, indent=1))
        if (missing or link_missing or link_wrong or thin or not fat
                or info_version != expected_version or info_name != 'Arsegramm'):
            raise SystemExit(5)
    finally:
        d.close()


def cmd_verify(dmg_path):
    from openmacdisk.writer import verify_image
    out = verify_image(dmg_path)
    print(json.dumps(out, ensure_ascii=False, indent=1))
    if out.get('errors'):
        raise SystemExit(4)


def main(argv):
    if len(argv) < 2:
        raise SystemExit(__doc__)
    cmd = argv[1]
    args = argv[2:]
    if cmd == 'extract':
        cmd_extract(args[0], args[1], args[2])
    elif cmd == 'merge':
        cmd_merge(args[0], args[1], args[2])
    elif cmd == 'dmg':
        cmd_dmg(args[0], args[1], args[2], *(args[3:4]))
    elif cmd == 'plist':
        cmd_plist(*args[:5])
    elif cmd == 'inspect':
        cmd_inspect(args[0], args[1])
    elif cmd == 'checkdmg':
        cmd_checkdmg(args[0], args[1], args[2] if len(args) > 2 else None)
    elif cmd == 'verify':
        cmd_verify(args[0])
    else:
        raise SystemExit('unknown command: ' + cmd)


if __name__ == '__main__':
    main(sys.argv)
