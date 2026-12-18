// Тестовый «дочерний процесс»: его снимают извне (как OOM-killer контейнера) — SIGKILL самому себе.
process.kill(process.pid, 'SIGKILL')
setInterval(() => {}, 1000)
