# aeS | ETS2 Mods

Сайт модификаций группы aeS для Euro Truck Simulator 2.

## Структура
- `index.html` — главная и каталог.
- `styles.css` — адаптивный интерфейс.
- `app.js` — каталог и карточки модов.
- `config.js` — публичная конфигурация Supabase.
- `downloads/` — файлы модификаций.

## Backend
Каталог читает только опубликованные записи из `public.aes_ets2_mods`. Публичный ключ Supabase предназначен для браузера; секретный ключ в репозиторий не добавлять.

## Первый релиз — aeS Optimizer 1.0.0
PowerShell-скрипт делает резервную копию игрового `config.cfg` и включает полноэкранный режим. V-Sync не меняется без явного параметра `-DisableVSync`. Прирост FPS не гарантируется: результат зависит от системы и настроек пользователя.

Запуск: открыть PowerShell в папке загрузки и выполнить:
`powershell -ExecutionPolicy Bypass -File .\aeS-Optimizer.ps1`

Для отключения V-Sync:
`powershell -ExecutionPolicy Bypass -File .\aeS-Optimizer.ps1 -DisableVSync`

Чтобы восстановить настройки, верните созданный файл `config.cfg.aeS-backup-...` на место `config.cfg`.

## Публикация
Cloudflare Pages project: `aes-ets2`, production branch: `ets2-site`, root directory: `aeS-ETS2`.
