// Подмена src/components/contractor/supplyRequestUi.js на стенде: ?supplyRequest=1 — просьба о ценах снабжения видна (прежний путь
// «попросить → ждёт отдела» проверяется, хотя в продукте она скрыта); без параметра — как в продукте.
export const SUPPLY_REQUEST_UI = new URLSearchParams(window.location.search).get('supplyRequest') === '1'
