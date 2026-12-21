// Тестовый «дочерний процесс»: набирает память до отказа кучи (--max-old-space-size задаёт родитель).
const keep = []
for (;;) keep.push(new Array(100_000).fill(`строка ${keep.length}`))
