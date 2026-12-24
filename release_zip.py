#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Create the final release ZIP with correct Unix modes and macOS symlinks.

Windows cannot create real symbolic links without special privileges, so the .app
folder inside the release directory stores placeholder files for framework symlinks.
This helper writes the ZIP entries for those files as real symlink records
(S_IFLNK + target text), so `unzip` on macOS/Linux restores a working .app; on Windows
the entries extract as small text files (use Arsegramm.dmg on macOS).

Already-compressed artifacts (dmg, exe, apk, images) are stored, everything else is deflated.

Usage:
  python tools/release_zip.py <release_dir> <out.zip> [--symlinks manifest.json] [--app-rel macOS/Arsegramm.app]
"""
from __future__ import annotations

import argparse
import json
import os
import stat
import sys
import time
import zipfile

STORED_EXT = {
    '.dmg', '.exe', '.apk', '.png', '.jpg', '.jpeg', '.webp', '.gif', '.ico',
    '.zip', '.7z', '.woff2', '.mp3', '.mp4', '.ogg', '.icns', '.dll', '.so', '.dylib',
}
REQUIRED = [
    'Windows/Arsegramm.exe',
    'Android/Arsegramm.apk',
    'macOS/Arsegramm.app/Contents/Info.plist',
    'macOS/Arsegramm.app/Contents/MacOS/Arsegramm',
    'macOS/Arsegramm.app/Contents/Resources/app.asar',
    'macOS/Arsegramm.app/Contents/Resources/server/server.js',
    'macOS/Arsegramm.dmg',
    'WEB/index.html',
    'README.txt',
    'CHANGELOG.txt',
    'INSTALLATION.txt',
    'CHECKSUMS.txt',
]


def _dt(mtime):
    t = time.localtime(max(mtime, 315532800))
    return (max(t.tm_year, 1980), t.tm_mon, t.tm_mday, t.tm_hour, t.tm_min, t.tm_sec)


def build(src_dir, out_zip, symlinks=None, app_rel='macOS/Arsegramm.app', level=6):
    src = os.path.abspath(src_dir)
    top = os.path.basename(src.rstrip('\\/'))
    links = dict(symlinks or {})
    app_prefix = app_rel.replace('\\', '/').strip('/') + '/'
    out_zip = os.path.abspath(out_zip)
    tmp_zip = out_zip + '.partial'
    if os.path.exists(tmp_zip):
        os.remove(tmp_zip)

    entries = []       # (rel, is_dir, full)
    for root, dirs, files in os.walk(src):
        dirs.sort()
        files.sort()
        rel_root = os.path.relpath(root, src).replace('\\', '/')
        rel_root = '' if rel_root == '.' else rel_root
        for d in dirs:
            entries.append(((rel_root + '/' + d) if rel_root else d, True, os.path.join(root, d)))
        for fn in files:
            entries.append(((rel_root + '/' + fn) if rel_root else fn, False, os.path.join(root, fn)))
    entries.sort(key=lambda e: e[0])

    used_links = set()
    n_files = n_dirs = n_links = n_stored = n_deflated = 0
    total_in = 0
    with zipfile.ZipFile(tmp_zip, 'w', allowZip64=True) as zf:
        for rel, is_dir, full in entries:
            arc = top + '/' + rel + ('/' if is_dir else '')
            st = os.stat(full)
            if is_dir:
                zi = zipfile.ZipInfo(arc, _dt(st.st_mtime))
                zi.create_system = 3
                zi.external_attr = ((stat.S_IFDIR | 0o755) << 16) | 0x10
                zi.compress_type = zipfile.ZIP_STORED
                zf.writestr(zi, b'')
                n_dirs += 1
                continue
            link_key = rel[len(app_prefix):] if rel.startswith(app_prefix) else None
            if link_key is not None and link_key in links:
                target = links[link_key].encode('utf-8')
                zi = zipfile.ZipInfo(arc, _dt(st.st_mtime))
                zi.create_system = 3
                zi.external_attr = (stat.S_IFLNK | 0o777) << 16
                zi.compress_type = zipfile.ZIP_STORED
                zi.file_size = len(target)
                zf.writestr(zi, target)
                used_links.add(link_key)
                n_links += 1
                n_stored += 1
                total_in += len(target)
                continue
            ext = os.path.splitext(rel)[1].lower()
            stored = ext in STORED_EXT
            zi = zipfile.ZipInfo(arc, _dt(st.st_mtime))
            zi.create_system = 3
            mode = 0o755 if (st.st_mode & 0o111) else 0o644
            zi.external_attr = (stat.S_IFREG | mode) << 16
            zi.compress_type = zipfile.ZIP_STORED if stored else zipfile.ZIP_DEFLATED
            zi.file_size = st.st_size
            if not stored:
                zi._compresslevel = level
            with open(full, 'rb') as fsrc, zf.open(zi, 'w') as fdst:
                while True:
                    chunk = fsrc.read(8 << 20)
                    if not chunk:
                        break
                    fdst.write(chunk)
            n_files += 1
            total_in += st.st_size
            if stored:
                n_stored += 1
            else:
                n_deflated += 1

    os.replace(tmp_zip, out_zip)
    missing_links = sorted(set(links) - used_links)
    return {
        'zip': out_zip, 'bytes': os.path.getsize(out_zip), 'bytes_in': total_in,
        'entries': n_files + n_dirs + n_links, 'files': n_files, 'dirs': n_dirs,
        'symlinks': n_links, 'symlinks_expected': len(links), 'symlinks_unused': missing_links,
        'stored': n_stored, 'deflated': n_deflated,
    }


def verify(out_zip, symlinks=None, app_rel='macOS/Arsegramm.app', full_crc=False):
    top = os.path.basename(os.path.abspath(out_zip))
    # top folder name = zip name without .zip
    if top.lower().endswith('.zip'):
        top = top[:-4]
    links = dict(symlinks or {})
    app_prefix = top + '/' + app_rel.replace('\\', '/').strip('/') + '/'
    with zipfile.ZipFile(out_zip) as zf:
        names = zf.namelist()
        nameset = set(names)
        missing = [r for r in REQUIRED if top + '/' + r not in nameset]
        link_ok = 0
        link_bad = []
        for rel, target in links.items():
            arc = app_prefix + rel
            if arc not in nameset:
                link_bad.append(rel + ' (missing entry)')
                continue
            info = zf.getinfo(arc)
            mode = (info.external_attr >> 16) & 0xFFFF
            data = zf.read(info)
            if not stat.S_ISLNK(mode):
                link_bad.append(rel + ' (not a symlink entry)')
            elif data.decode('utf-8', 'replace') != target:
                link_bad.append(rel + ' (wrong target)')
            else:
                link_ok += 1
        bad_crc = zf.testzip() if full_crc else None
        return {
            'zip': out_zip, 'bytes': os.path.getsize(out_zip), 'entries': len(names),
            'top': top, 'missing_required': missing, 'symlinks_ok': link_ok,
            'symlinks_bad': link_bad, 'bad_crc_entry': bad_crc,
        }


def main(argv):
    ap = argparse.ArgumentParser()
    sub = ap.add_subparsers(dest='cmd', required=True)
    b = sub.add_parser('build')
    b.add_argument('src_dir'); b.add_argument('out_zip')
    b.add_argument('--symlinks'); b.add_argument('--app-rel', default='macOS/Arsegramm.app')
    b.add_argument('--level', type=int, default=6)
    v = sub.add_parser('verify')
    v.add_argument('zip'); v.add_argument('--symlinks'); v.add_argument('--app-rel', default='macOS/Arsegramm.app')
    v.add_argument('--crc', action='store_true')
    args = ap.parse_args(argv)
    links = {}
    if getattr(args, 'symlinks', None):
        with open(args.symlinks, encoding='utf-8') as f:
            links = json.load(f).get('symlinks', {})
    if args.cmd == 'build':
        out = build(args.src_dir, args.out_zip, links, args.app_rel, args.level)
        print(json.dumps(out, ensure_ascii=False))
        if out['symlinks_unused']:
            print('WARNING: symlink manifest entries without files: %r' % out['symlinks_unused'][:10], file=sys.stderr)
            raise SystemExit(6)
    else:
        out = verify(args.zip, links, args.app_rel, args.crc)
        print(json.dumps(out, ensure_ascii=False))
        if out['missing_required'] or out['symlinks_bad'] or out['bad_crc_entry']:
            raise SystemExit(7)


if __name__ == '__main__':
    main(sys.argv[1:])
