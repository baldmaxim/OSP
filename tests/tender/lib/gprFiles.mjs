// Файлы вкладки «ГПР» для стенда и теста (вымышленные): байты PDF у каждого файла свои (tag), поэтому sha256 и размер у файлов стенда разные, а тест
// может прислать «тот же файл» (те же байты) или другой. Модуль чистый: без node и браузера.
export const pdfText = (tag) => `%PDF-1.1\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>endobj\n% ${tag}\ntrailer<</Root 1 0 R>>\n%%EOF\n`
export const PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
export const MD_TEXT = '# График строительных работ\n| 10 | 02.04 | Демонтаж ограждения котлована |\n'
