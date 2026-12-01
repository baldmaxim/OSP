"""Создаёт черновик передачи с техническим состоянием Git; решения дописывает агент."""

import re
import subprocess
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

# Часовой пояс дат журнала и передач (Москва = +3).
TZ_OFFSET_HOURS = 3
ROOT = Path(__file__).resolve().parents[1]


def git(*args):
    result = subprocess.run(
        ['git', '-c', 'core.quotepath=false', *args],
        cwd=ROOT, text=True, encoding='utf-8', errors='replace', capture_output=True,
    )
    return result.stdout.strip() if result.returncode == 0 else 'не найдено'


def main():
    if hasattr(sys.stdout, 'reconfigure'):
        sys.stdout.reconfigure(encoding='utf-8')
        sys.stderr.reconfigure(encoding='utf-8')
    if len(sys.argv) != 2 or not re.fullmatch(r'[a-z0-9]+(?:-[a-z0-9]+)*', sys.argv[1]):
        print('Использование: handoff_state.py <тема-латиницей-через-дефис>', file=sys.stderr)
        raise SystemExit(2)
    topic = sys.argv[1]
    date = datetime.now(timezone(timedelta(hours=TZ_OFFSET_HOURS))).date().isoformat()
    path = ROOT / '.local' / f'handoff-{topic}-{date}.md'
    if path.exists():
        print(f'Файл уже существует: {path}', file=sys.stderr)
        raise SystemExit(1)

    branch = git('branch', '--show-current') or '(без ветки)'
    head = git('rev-parse', 'HEAD')
    upstream = git('rev-parse', '@{upstream}')
    status = git('status', '--short', '--untracked-files=all') or 'чистое дерево'
    commits = git('log', '-5', '--format=%h %s') or 'коммитов нет'
    changed = git('diff', '--name-only', 'HEAD') or 'нет'

    markdown = f'''# Передача: {topic}

## Состояние из Git

- Дата: {date}.
- Ветка: `{branch}`.
- HEAD: `{head}`.
- Локально известная вершина upstream: `{upstream}`. Это не результат нового `git fetch`.
- Последние коммиты:

```text
{commits}
```

- Изменённые файлы относительно HEAD:

```text
{changed}
```

- Полное состояние рабочего дерева; строки могут относиться к другим сессиям:

```text
{status}
```

## Источники и решения

Заполнить: ссылки на карточку в `.local/tasks.md`, план, решения владельца (ссылками, не пересказом).

## Сделано на этом этапе

Заполнить: коротко, с коммитами именно этой задачи.

## Проверки

Заполнить: что прогнано на этом HEAD и с каким итогом; что не прогнано и почему.

## Следующий этап и критерии готовности

Заполнить: задание, критерии приёмки, обязательные проверки, что остаётся непокрытым.

## Вопросы владельцу

Заполнить: открытые вопросы (— если нет).

## Ловушки, приёмы, замороженное

Заполнить: найденные ловушки и приёмы; что не пересматривать без нового факта из кода.

## Первая фраза новой сессии

Продолжи «<заголовок карточки>»: этап <…>. Передача — `.local/handoff-{topic}-{date}.md`
'''
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open('x', encoding='utf-8') as file:
        file.write(markdown)
    print(f'Черновик передачи: {path}')


if __name__ == '__main__':
    main()
