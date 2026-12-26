param(
  [switch]$DisableVSync
)
$ErrorActionPreference = "Stop"
$gameDir = Join-Path ([Environment]::GetFolderPath("MyDocuments")) "Euro Truck Simulator 2"
$config = Join-Path $gameDir "config.cfg"
if (-not (Test-Path $config)) {
  Write-Host "Не найден config.cfg: $config" -ForegroundColor Yellow
  Write-Host "Один раз запусти ETS2, закрой игру и повтори запуск." -ForegroundColor Yellow
  Read-Host "Нажми Enter для выхода" | Out-Null
  exit 1
}
$stamp = Get-Date -Format "yyyyMMdd-HHmmss"
$backup = "$config.aeS-backup-$stamp"
Copy-Item -LiteralPath $config -Destination $backup
$content = Get-Content -LiteralPath $config -Raw
function Set-ConfigValue([string]$Text,[string]$Key,[string]$Value) {
  $pattern = '(?m)^\s*uset\s+' + [regex]::Escape($Key) + '\s+"[^"]*"'
  $line = 'uset ' + $Key + ' "' + $Value + '"'
  if ([regex]::IsMatch($Text,$pattern)) { return [regex]::Replace($Text,$pattern,$line,1) }
  return $Text.TrimEnd() + "`r`n" + $line + "`r`n"
}
$content = Set-ConfigValue $content "r_fullscreen" "1"
if ($DisableVSync) {
  $content = Set-ConfigValue $content "r_vsync" "0"
  Write-Host "Вертикальная синхронизация отключена. Возможны разрывы изображения." -ForegroundColor Yellow
} else {
  Write-Host "V-Sync не меняли. Для отключения запусти скрипт с параметром -DisableVSync." -ForegroundColor Gray
}
Set-Content -LiteralPath $config -Value $content -Encoding UTF8
Write-Host ""
Write-Host "aeS Optimizer применён." -ForegroundColor Green
Write-Host "Резервная копия: $backup" -ForegroundColor Cyan
Write-Host "Если что-то пошло не так, верни резервную копию на место config.cfg."
Read-Host "Нажми Enter для выхода" | Out-Null