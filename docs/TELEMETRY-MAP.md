# Карта каналов TenguBox

Срез Windows x64, 11 декабря 2026. Числа в скобках — десятичные смещения первого совпадения от начала файла. Строка в пакете доказывает наличие литерала, но сама по себе не доказывает сетевую отправку или её блокировку.

* CLI 2.1.328, нативный Bun PE32+, 379651744 байта. REA inspect_pe_resources, SHA-256 `551d573567b46ce78aba1b20beb20ac2494f5f8adffd1b41dfd269a96e1d9839`. Дополнительно выполнен поиск ASCII в бинарнике. Полная декомпиляция нативного кода не проводилась.
* Desktop MSIX 6.28899.6.0, package.json 6.28899.6. REA analyze_javascript_application, SHA-256 app.asar `1165371d698a7e247475cd7bfbf2ea52b06846a1a514bdf5727c135cdfdd3b66`. Вторая выборка — .vite/build/launcher.js и index.chunk-B1TJre3J.js, 3903 узла AST, 26 находок, 2 из 1099 JS/JSON-кандидатов. Дополнительно прочитаны файлы внутри архива по таблице ASAR. REA обнаружил несовпадение хешей шести внешних нативных файлов (claude-native, два conpty, github-mcp, два msal). Анализ продолжен в record-and-continue, эти файлы не использовались как доверенный источник. Причина расхождения не установлена.
* REA inspect_electron_fuses, Claude.exe SHA-256 `92bad510226987b17b554d90f21457fa3fa766c7e08f2b0a6dfbd6fc77a1aa3b`. Включены проверка целостности и OnlyLoadAppFromAsar, отключена поддержка NODE_OPTIONS. Подмена архива несовместима с сохранением штатной проверки. Лаунчер проверяет хеш и применяет профиль при каждом старте. Оболочка и локальная сессия Code имеют разное покрытие.

| Канал и данные | Адрес или место | Управление | Проверка и границы |
|---|---|---|---|
| События использования CLI, счётчики | /api/event_logging (164243216), домен по этой строке не установлен | DISABLE_TELEMETRY=1 (162312504), DO_NOT_TRACK=1 | doctor, запуск CLI. В B1TJre3J видна ветка no-telemetry. Общий API остаётся доступен |
| Исключения, время ошибки, Sentry | o1158394.ingest.us.sentry.io в обоих пакетах, Desktop index.pre.js | DISABLE_ERROR_REPORTING=1 (162336984), фильтр Node для ingest, hosts для точного имени | В B1TJre3J есть ранний выход до dispatch. verify проверяет Node и разрешение имени отдельно |
| Флаги экспериментов | growthbook (162385027), /api/eval (166940664), statsig.com в MXo80XWn | Штатный CLAUDE_CODE_DISABLE_FEATURE_FLAGS=1 с 2.1.319, DISABLE_GROWTHBOOK=1 для старых CLI | statsig.anthropic.com, api.statsig.com не найдены буквально. Зависимость входа от них не установлена. Отключение флагов может отключить Remote Control |
| Отзывы пользователя и опросы | /feedback, /bug, /share | DISABLE_FEEDBACK_COMMAND (162337052), DISABLE_BUG_COMMAND (162336892), CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY | doctor. Это также выключает явную отправку отзывов |
| Datadog, журналы и события браузера | http-intake.logs.us5.datadoghq.com (CLI 163831008), browser-intake-datadoghq.com и варианты ap1/ap2/us3/us5 в обоих | Фильтр Node, точные имена hosts | verify. Строки SDK могут относиться к сторонним интеграциям. api.datadoghq.com оставлен рабочим |
| Segment | api.segment.io не найден буквально ни в одном файле | Фильтр Node и опциональный hosts | verify, использование клиентом не подтверждено |
| OTLP, метрики, логи и трассировки | OTEL_EXPORTER_OTLP_ENDPOINT (162319320), /v1/metrics, /v1/logs, /v1/traces (168026596/616/632) | CLAUDE_CODE_ENABLE_TELEMETRY=0 (162498472), OTEL_SDK_DISABLED=true и экспортёры none для совместимых SDK | OTEL_SDK_DISABLED не найден буквально. Локальный тест с приёмником. Произвольный URL коллектора не определяется по DNS |
| Диагностика оболочки | index.chunk-CCkEi--u.js содержит /v1/desktop/diagnostic_counts и /v1/desktop/otlp/v1/logs | Общий домен API не блокируется. Переменные Code в этом файле назначаются дочернему процессу | Нет доказательства отключения внутри Electron. Нужен замер на авторизованной сессии |
| Проверка релиза, версия | api.github.com, storage.googleapis.com (CLI 163177924), есть в ASAR | DISABLE_AUTOUPDATER (162336800) и CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC (162312456) наследуются без изменения | Вторая переменная также ограничивает обновления. electron-updater буквально не найден. Отдельный лишний ping не установлен |
| Рабочие обращения | api.anthropic.com, claude.ai, console.anthropic.com | Сохранены, токены не читаются | verify проверяет маршрутизацию. Успешный TLS не доказывает вход или ответ модели |
| Дочерние процессы, MCP, statusLine и hooks | Произвольные адреса и файлы | Наследование env, NODE_OPTIONS (162185568) для Node | Собственный runtime, явный env, прокси и удалённые процессы могут обойти профиль |

## Локальные данные

В пользовательском ~/.claude/settings.json и проектных .claude/settings.json, .claude/settings.local.json проверяются только имена параметров и совпадение значений профиля. ~/.claude.json может содержать состояние обновлений, проектов и авторизации. Не публикуйте его. Ключи metrics, autoUpdates, autoUpdatesChannel, cleanupPeriodDays (162589172), statusLine (158981720), hooks и env учитываются в диагностике. Наличие ключа не доказывает, что текущий клиент его читает. cleanupPeriodDays относится к локальному хранению. Не выставляем ноль автоматически.

На машине обнаружены projects, cache, debug, shell-snapshots, telemetry. Для projects учитываются только *.jsonl (включая вложенные сессии). Также предусмотрены statsig, todos, logs. Ротация по mtime выполняется отдельно, с предварительным просмотром. Удаление истории влияет на возобновление диалогов.

Справка Anthropic о [сборе данных](https://code.claude.com/docs/en/data-usage), [флагах и версиях](https://code.claude.com/docs/en/env-vars) и [настройках](https://code.claude.com/docs/en/settings).

## Desktop

Повторная проверка от 12 декабря 2026. Прямая [поставка MSIX x64](https://support.claude.com/en/articles/12622703-deploy-claude-desktop-for-windows) дала 19.9903.1. REA inspect_electron_fuses подтвердил прежние ограничения NODE_OPTIONS и ASAR. SHA-256 EXE `f5d7f55db6b26fa086fda07df2f263fc0a941b1b2aa93f4bbaa687f6c6aa9eb2`. REA analyze_javascript_application с выборкой package.json, SHA-256 ASAR `85c7ed7770a4ccd6fe24ce6f4daffc78106717f267ad9fd986f5862fa4162201`. В архиве встречаются DISABLE_TELEMETRY (1154173), DISABLE_ERROR_REPORTING (1155883), DISABLE_GROWTHBOOK (1382852), CLAUDE_CODE_DISABLE_FEATURE_FLAGS (1371055), datadoghq.com (9666056), ingest.us.sentry.io (40261265), /v1/logs (17774504).

После штатного обновления CLI до 2.1.346 REA inspect_pe_resources подтвердил PE32+ 309195424 байта, SHA-256 `04bb534359956e47bd24441143fa86687b55054b6fc4ed7951ae7428589a655a`. Дополнительный поиск по байтам обнаружил DISABLE_TELEMETRY (106313216), DISABLE_ERROR_REPORTING (106313539), CLAUDE_CODE_DISABLE_FEATURE_FLAGS (106270500), /v1/logs (106835073). В обоих новых файлах api.statsig.com и api.segment.io буквально не найдены. Результаты реальных запусков и границы доказательства приведены в [журнале](evidence/README.md).
