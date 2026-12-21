// Тестовый «дочерний процесс»: пишет в stderr слова, похожие на признаки нехватки памяти, но не сообщение V8 о пределе кучи,
// и снимается извне (SIGKILL самому себе).
process.stderr.write('heap snapshot не нужен; out of memory? allocation failed в сторонней библиотеке\n')
process.kill(process.pid, 'SIGKILL')
setInterval(() => {}, 1000)
