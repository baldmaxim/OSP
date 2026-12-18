// Тестовый «дочерний процесс»: отвечает мусором вместо протокола.
process.send({ k: 'nonsense' }, () => setTimeout(() => process.exit(0), 100))
