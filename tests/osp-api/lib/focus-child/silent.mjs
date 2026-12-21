// Тестовый «дочерний процесс»: читает вход и завершается успешно, ничего не ответив.
for await (const c of process.stdin) void c
process.exit(0)
