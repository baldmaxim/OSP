// Экран раздела «Договоры» обрезает вылезшее за край, и страница вбок не прокручивается: проверяются сами блоки.
// Возвращает до трёх торчащих блоков; то, что лежит в своей горизонтальной прокрутке, не в счёт.
export const clipped = (page, blocks = '.tsc-panel *') => page.evaluate((selector) => [...document.querySelectorAll(selector)]
  .filter((el) => el.getBoundingClientRect().right > window.innerWidth + 1 && !el.closest('.vor-scroll, .sh-registry-scroll'))
  .map((el) => `${el.tagName} ${el.getAttribute('class') || ''}`).slice(0, 3), blocks)
