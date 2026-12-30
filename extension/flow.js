// Сценарий «Заполнить декларацию». Без Chrome и DOM: сайт, файл, NBG и панель передаются в deps.
// deps: { today, input: { date, usd }, ui: { log, block, ask, pastTable }, storage: { readYear, writeYear }, fetchRate,
//         ui.block — блок вывода { title, rows: [[подпись, значение]], steps: [текст], cls }.
//         rs: { openDeclPage, listDeclarations, selectMonth, openForm, fillFields } }
import { incomeDateRange, checkIncomeDate, parseUsd, monthName, pastIncomes, zeroIncome, makeIncome, addIncome, missingMonths, declarationFields, formatMoney, formatDate } from './core.js';

const PAY_URL = 'https://www.rs.ge/ePaymentTabOne-EN';
const num = (s) => Number(String(s).replace(/[\s,]/g, ''));

// Прошлые месяцы года без записи в файле. Нет доходов — месяцы с 0. Есть — таблица. Возвращает данные года.
async function askPastIncomes({ ui, storage, fetchRate }, data, missing) {
  const year = missing[0].slice(0, 4);
  const names = missing.map(monthName).join(', ');
  if (!(await ui.ask(`В файле ${year}.json нет записей за: ${names}. Поле 15 — сумма за весь год.\nБыли доходы в эти месяцы?`))) {
    const next = missing.reduce((d, m) => addIncome(d, zeroIncome(m)), data);
    await storage.writeYear(next);
    ui.block({ title: `✓ Месяцы без дохода записаны в ${year}.json`, rows: missing.map((m) => [monthName(m), '0']) });
    return next;
  }
  for (;;) {
    const rows = await ui.pastTable(missing);
    if (!rows) throw new Error('Шаг 2: остановлено.\nНа RS ничего не изменено.');
    try {
      let next = data;
      const lines = [];
      for (const { date, usd } of pastIncomes(rows)) {
        if (usd === 0) {
          next = addIncome(next, zeroIncome(date.slice(0, 7)));
          lines.push([monthName(date.slice(0, 7)), '0']);
          continue;
        }
        const { rate } = await fetchRate(date);
        const income = makeIncome(date, usd, rate);
        next = addIncome(next, income);
        lines.push([formatDate(date), `${formatMoney(income.usd)} USD × ${rate} = ${formatMoney(income.gel)} GEL`]);
      }
      await storage.writeYear(next);
      ui.block({ title: `✓ Прошлые доходы записаны в ${year}.json`, rows: lines });
      return next;
    } catch (e) {
      ui.log(`${e.message}\nФайл не изменён. Исправьте таблицу и нажмите «Сохранить и продолжить» снова.`, 'err');
    }
  }
}

export async function fillDeclaration(deps) {
  const { today, input, ui, storage, fetchRate, rs } = deps;
  const nothing = 'ничего не изменено';
  let state = nothing;
  try {
    // Шаг 2. Ввод
    checkIncomeDate(input.date, today);
    const usd = parseUsd(input.usd);
    const date = input.date;
    const month = date.slice(0, 7);
    const year = Number(date.slice(0, 4));
    let data = await storage.readYear(year);
    const missing = missingMonths(data, month);
    if (missing.length) data = await askPastIncomes(deps, data, missing);

    // Шаг 3. Курс и расчёт
    let income = null;
    if (usd > 0) {
      const { rate } = await fetchRate(date);
      income = makeIncome(date, usd, rate);
      data = addIncome(data, income);
      ui.block({
        title: '✓ Расчёт',
        rows: [
          ['Дата дохода', formatDate(date)],
          ['Сумма', `${formatMoney(income.usd)} USD`],
          ['Курс NBG', String(rate)],
          ['Доход', `${formatMoney(income.gel)} GEL`],
          ['Налог 1%', `${formatMoney(income.tax_gel)} GEL`],
        ],
      });
    } else {
      addIncome(data, zeroIncome(month)); // только проверка: записанный доход за месяц — ошибка
      ui.block({ title: `✓ ${monthName(month)}: дохода нет` });
    }
    const { field15, field20 } = declarationFields(data, month);

    // Шаг 4. Страница деклараций; декларации за месяц — запросом, без кликов
    const tabId = await rs.openDeclPage();
    const rows = await rs.listDeclarations(tabId, month);

    // Шаг 5. Существующая декларация или New return. Все вопросы — до первого клика на сайте.
    const sent = rows.find((r) => r.status !== '0');
    if (sent) throw new Error(`Шаг 5: в этом месяце уже есть декларация №${sent.seq} (${sent.text}).\nНа RS ничего не изменено.`);
    let seq = null;
    if (rows.length) {
      const others = rows.length > 1 ? `\nЕщё сохранённые за этот месяц: ${rows.slice(1).map((r) => `№${r.seq}`).join(', ')}. Их расширение не трогает.` : '';
      const yes = await ui.ask(`За ${month} уже есть сохранённая декларация №${rows[0].seq}. Открыть её и заполнить поля 15 и 20?${others}`);
      if (!yes) throw new Error('Шаг 5: вы отказались открывать сохранённую декларацию.\nНа RS ничего не изменено.');
      seq = rows[0].seq;
    }
    await rs.selectMonth(tabId, month);
    // Окошко RS (alert) останавливает страницу, поэтому подсказка нужна до открытия формы.
    if (month === incomeDateRange(today).max.slice(0, 7)) {
      ui.log('RS покажет окошко о будущем периоде. Это предупреждение: нажмите «OK».', 'warn');
    }
    if (!seq) state = `возможно, создан пустой черновик за ${month}`;
    const { number } = await rs.openForm(tabId, month, seq);
    state = seq ? `открыта сохранённая декларация №${number}, поля не заполнены` : `создан черновик №${number} за ${month}, поля не заполнены`;

    // Шаг 6. Заполнение
    const r = await rs.fillFields(tabId, field15, field20);
    state = `в декларации №${number} заполнены поля 15 и 20, не сохранено`;
    const show = (v) => (Number.isFinite(num(v)) ? formatMoney(num(v)) : 'не найдено');
    ui.block({
      title: `✓ Декларация №${number}, ${monthName(month)}`,
      rows: [
        ['Поле 15, с начала года', show(r.c15)],
        ['Поле 20, за месяц', show(r.c20)],
        ...(num(r.c17) === num(r.c20) ? [] : [['Поле 17, посчитал сайт', show(r.c17)]]),
        ['Поле 26, налог', show(r.c26)],
      ],
    });

    // Шаг 7. Запись в файл
    if (income) {
      try {
        await storage.writeYear(data);
      } catch (e) {
        throw new Error(`Шаг 7: доход не записан в файл ${year}.json.\nОшибка: ${e.message}\nЧто сделать: добавьте в файл вручную: ${JSON.stringify(income)}`);
      }
      ui.block({ title: `✓ Доход записан в ${year}.json` });
    }
    const steps = ['Проверить поля 15 и 20.', 'Отправить декларацию.'];
    if (num(r.c26) !== 0) steps.push(`Оплатить налог на сайте:\n${PAY_URL}`);
    ui.block({ title: 'Что сделать дальше', steps, cls: 'next' });
  } catch (e) {
    ui.log(state === nothing ? e.message : `${e.message}\n\nНа RS: ${state}.`, 'err');
  }
}
