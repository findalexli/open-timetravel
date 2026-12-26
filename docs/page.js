// Everything that moves on the page. data.json comes from eval/site_data.py, forecast.json from forecast/site_data.py.
const $ = id => document.getElementById(id);
const DAY = 864e5;
const el = (tag, props = {}, ...inside) => {
  const e = Object.assign(document.createElement(tag), props);
  e.append(...inside);
  return e;
};
const draw = (tag, attributes, text) => {
  const e = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(attributes)) e.setAttribute(k, v);
  if (text != null) e.textContent = text;
  return e;
};
const write = options => { const f = new Intl.DateTimeFormat('en-US', {timeZone: 'UTC', ...options}); return t => f.format(new Date(t)) };
const short = write({month: 'short', day: 'numeric'}), day = write({month: 'short', day: 'numeric', year: 'numeric'});
const long = write({month: 'long', day: 'numeric', year: 'numeric'}), month = write({month: 'long', year: 'numeric'});
const iso = t => new Date(t).toISOString().slice(0, 10);
const host = url => new URL(url).hostname.replace(/^www\./, '');
const percent = p => Math.round(100 * p) + '%';
const load = file => fetch(file).then(r => r.json());

const COLOR = {you: '#ffb800', news: '#1434cb', memory: '#9a9a96', market: '#111'};
const NAME = {you: 'You', news: 'Opus reading the news', memory: 'Opus from memory', market: 'The market that day'};

const later = load('forecast.json');
const data = await load('data.json');
searchList(data.topics);
exampleQuestion(data.example);
leaks(data.leaks);
reach();
wikipedia();
corpus(data.months);
size(data);
try {
  const {questions, scores, sealed} = await later;
  game(questions.filter(q => q.asked[0].pages.length >= 4 || '#q-' + q.id === location.hash));
  results(scores);
  openQuestions(sealed);
} catch (e) {
  $('game-question').textContent = 'The questions did not load. Please reload the page.';
  throw e;
}
// The lists have grown since the browser jumped to the place in the address.
if (location.hash) (document.querySelector(location.hash) ?? $('game')).scrollIntoView();

/* One page in a list: when it was saved, its headline, its site. */
function pageRow(title, url, saved, when) {
  const link = el('a', {href: url, title}, el('span', {textContent: title}));
  return el('li', {className: 'page'}, el('time', {dateTime: iso(saved), textContent: when(saved)}), link, el('small', {textContent: host(url)}));
}
function cover(row, covered) {
  row.classList.toggle('later', covered);
  row.querySelector('a').tabIndex = covered ? -1 : 0;
  row.querySelector('a').ariaHidden = covered;
}

function searchList(topics) {
  const list = $('list'), line = $('cutoff'), date = $('date');
  const ABOVE = 8, BELOW = 6; // rows to draw on either side of the date
  let topic, rows, times, cuts, now;

  function open(t) {
    topic = t;
    for (const b of $('topics').children) b.setAttribute('aria-pressed', b.textContent === t.label);
    times = t.pages.map(p => p.saved * 1000);
    cuts = t.runs.map(([cutoff]) => cutoff * 1000);
    for (const li of [...list.children]) if (li !== line) li.remove();
    rows = t.pages.map((p, n) => Object.assign(pageRow(p.title.replaceAll('*', ''), p.url, times[n], short), {page: n}));
    date.min = iso(cuts[0]);
    date.max = iso(cuts.at(-1));
    show(cuts.indexOf(Date.parse(t.start)));
    $('key').replaceChildren(
      el('span', {}, el('b', {style: 'color:var(--read)', textContent: 'Blue'}), `: found by a search for “${t.query}” on that date`),
      el('span', {}, el('b', {textContent: 'Grey'}), ': saved by then, but ranked lower'),
      el('span', {}, el('b', {className: 'ink', textContent: 'Black'}), ': not saved yet'));
  }

  function show(i, typed) {
    now = i;
    const at = times.filter(t => t <= cuts[i]).length, found = new Set(topic.runs[i][1]);
    rows.forEach((li, n) => {
      cover(li, n >= at);
      li.classList.toggle('found', found.has(li.page));
    });
    // Above the line: every result, then the latest other pages while there is room.
    const saved = rows.slice(0, at);
    let room = ABOVE - saved.filter(li => found.has(li.page)).length;
    const above = saved.toReversed().filter(li => found.has(li.page) || room-- > 0).reverse();
    const below = rows.slice(at, at + BELOW);
    line.before(...above);
    line.after(...below);
    for (const li of rows) if (!above.includes(li) && !below.includes(li)) li.remove();
    if (!typed) date.value = iso(cuts[i]);
    $('count').textContent = `${found.size} results`;
    $('earlier').disabled = i === 0;
    $('later').disabled = i === cuts.length - 1;
  }

  // Step to the next date that changes the list, and keep the line still while the list moves past it.
  function step(by) {
    const same = i => topic.runs[i][1].join() === topic.runs[now][1].join();
    let i = now + by;
    while (cuts[i + by] && same(i)) i += by;
    if (!cuts[i]) return;
    const before = line.getBoundingClientRect().top;
    show(i);
    scrollBy({top: line.getBoundingClientRect().top - before, behavior: 'instant'});
  }
  $('earlier').onclick = () => step(-1);
  $('later').onclick = () => step(1);
  date.oninput = () => { if (date.value) show(Math.max(0, cuts.findLastIndex(c => c <= date.valueAsNumber)), true) };
  date.onblur = () => { date.value = iso(cuts[now]) };

  // Dragging moves the line with the pointer, and the date by how many rows it has crossed.
  const place = i => times.filter(t => t <= cuts[i]).length;
  let grab = null;
  line.onpointerdown = e => {
    if (e.target.closest('input,button')) return;
    e.preventDefault();
    grab = {y: e.clientY, top: line.getBoundingClientRect().top, row: place(now)};
    line.classList.add('held');
  };
  addEventListener('pointermove', e => {
    if (!grab) return;
    const row = grab.row + (e.clientY - grab.y) / 26;
    const off = i => Math.abs(place(i) - row);
    const near = cuts.reduce((best, _, i) => off(i) < off(best) ? i : best, now);
    if (near !== now) show(near);
    line.style.transform = '';
    line.style.transform = `translateY(${grab.top + e.clientY - grab.y - line.getBoundingClientRect().top}px)`;
  });
  for (const end of ['pointerup', 'pointercancel']) addEventListener(end, () => {
    grab = null;
    line.classList.remove('held');
    line.style.transform = '';
  });

  for (const t of topics) $('topics').append(el('button', {className: 'as-link', textContent: t.label, onclick: () => open(t)}));
  open(topics[0]);
}

function game(questions) {
  const seed = Math.floor(Math.random() * 1e9), mix = q => (Number(q.id) * 2654435761 + seed) % 4294967296;
  const order = questions.sort((a, b) => mix(a) - mix(b));
  const wanted = order.findIndex(q => '#q-' + q.id === location.hash); // a link to one question
  if (wanted > 0) order.unshift(...order.splice(wanted, 1));
  const who = ['you', 'news', 'memory', 'market'], lost = {you: 0, news: 0, memory: 0, market: 0};
  let at = 0, played = 0;

  function show() {
    const q = order[at % order.length], first = q.asked[0];
    const row = ([title, url, saved]) => pageRow(title, url, saved, short);
    const known = first.pages.map(row), unknown = q.later.map(row);
    known.forEach(li => li.classList.add('found'));
    unknown.forEach(li => { li.classList.add('found'); cover(li, true) });
    $('game-question').textContent = q.question;
    $('about').replaceChildren(`To be settled by ${long(q.ends)}. `, el('a', {href: q.url, textContent: 'Rules on Polymarket'}), ' (that page shows the answer)');
    $('news').replaceChildren(...known, el('li', {className: 'date'}, `As of ${long(first.at)}`, el('small', {textContent: `${known.length} of the ${first.shown} pages Opus was shown`})), ...unknown);
    $('odds').value = 50;
    $('said').textContent = '50%';
    $('ask').hidden = $('skip').hidden = false;
    $('answer').hidden = true;
  }

  function reveal(you) {
    const q = order[at % order.length], first = q.asked[0], odds = {you, news: first.news, memory: first.memory, market: first.market};
    const points = p => 100 * (p - q.outcome) ** 2;
    for (const li of $('news').querySelectorAll('.later')) cover(li, false);
    $('ask').hidden = $('skip').hidden = true;
    $('answer').hidden = false;
    $('verdict').textContent = `${q.outcome ? 'Yes, it happened.' : 'No, it did not happen.'}`;
    $('odds-said').replaceChildren(...['', 'Odds', 'Points lost'].map(t => el('span', {textContent: t})), ...who.flatMap(k => {
      const name = el('span', {textContent: NAME[k]});
      name.style.setProperty('--who', COLOR[k]);
      return [name, el('b', {textContent: percent(odds[k])}), el('b', {textContent: Math.round(points(odds[k]))})];
    }));
    $('why').textContent = first.why ? `Opus’s reason: ${first.why}` : '';
    played++;
    for (const k of who) lost[k] += points(odds[k]);
    const average = k => Math.round(lost[k] / played);
    $('score').textContent = `After ${played} question${played > 1 ? 's' : ''}, points lost on average: you ${average('you')}, Opus with the news ${average('news')}, Opus from memory ${average('memory')}, the market ${average('market')}. Always saying 50% loses 25.`;
    curve(q, you);
  }

  $('odds').oninput = () => $('said').textContent = $('odds').value + '%';
  $('ask').onsubmit = e => { e.preventDefault(); reveal($('odds').value / 100) };
  $('next').onclick = $('skip').onclick = () => { at++; show(); $('game').scrollIntoView({block: 'start'}) };
  show();
}

function curve(q, you) {
  const svg = $('curve'), W = svg.clientWidth, H = 240, R = 48, T = 14, B = 28;
  const time = d => Date.parse(d + 'T00:00Z') / 1000, start = q.curve[0][0], end = Math.max(q.curve.at(-1)[0], time(q.settled));
  const x = t => (t - start) / (end - start) * (W - R), y = p => T + (1 - p) * (H - T - B);
  const asked = q.asked[0].at, cut = x(time(asked));
  const dot = (t, p, who) => {
    const c = draw('circle', {cx: x(t), cy: y(p), r: 7, fill: COLOR[who], stroke: '#fff', 'stroke-width': 2});
    c.append(draw('title', {}, `${NAME[who]}: ${percent(p)}`));
    return c;
  };
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  svg.replaceChildren(
    ...[0, .5, 1].flatMap(p => [draw('line', {x1: 0, x2: W - R, y1: y(p), y2: y(p), stroke: '#dcdcd8'}), draw('text', {x: W - R + 8, y: y(p) + 5}, percent(p))]),
    draw('polyline', {points: q.curve.map(([t, p]) => `${x(t)},${y(p)}`).join(' '), fill: 'none', stroke: COLOR.market, 'stroke-width': 2.5, 'stroke-linejoin': 'round'}),
    draw('line', {x1: cut, x2: cut, y1: T - 8, y2: H - B, stroke: '#d9230f', 'stroke-width': 4}),
    ...q.asked.map(a => dot(time(a.at), a.news, 'news')), dot(time(asked), you, 'you'),
    draw('text', {x: cut, y: H - 6, 'text-anchor': 'middle'}, short(asked)));
  if (W - R - cut > 110) svg.append(draw('text', {x: W - R, y: H - 6, 'text-anchor': 'end'}, short(q.settled)));
}

/* Bars with their number in front: [number, name, colour, length, interval], lengths as a share of the width. */
function bars(target, rows, mark) {
  const across = share => 100 * share + '%';
  target.replaceChildren(...rows.map(([number, name, color, length, interval]) => {
    const bar = el('i');
    bar.style.width = across(length);
    const row = el('div', {}, el('b', {textContent: number}), el('div', {}, el('span', {textContent: name}), bar));
    if (interval) {
      const reach = el('i');
      reach.style.marginLeft = across(interval[0]);
      reach.style.width = across(interval[1] - interval[0]);
      bar.after(reach);
    }
    row.style.setProperty('--who', color);
    return row;
  }));
  if (mark) {
    const line = el('em', {}, el('span', {textContent: mark[1]}));
    line.style.left = across(mark[0]);
    target.append(el('div', {className: 'mark'}, line));
  }
}

function results({test, dates, remembered}) {
  const find = (summary, start) => summary[Object.keys(summary).find(k => k.startsWith(start))];
  const main = find(test, 'main'), MOST = .3; // the longest bar
  const who = [['memory', 'memory'], ['news', 'search'], ['market', 'market']];
  const lost = (summary, k, key, name = NAME[k]) => [(100 * summary[key].brier).toFixed(1), name, COLOR[k], summary[key].brier / MOST, summary[key].interval.map(v => v / MOST)];
  bars($('scores'), who.map(([k, key]) => lost(main, k, key)), [.25 / MOST, 'Always saying 50%: 25']);
  const older = find(remembered, 'main');
  bars($('older'), [lost(older, 'memory', 'memory', 'Opus from memory, May 2026'), lost(older, 'market', 'market', 'The market, May 2026')]);

  const svg = $('dates'), at = [1, 2, 3].map(i => find(dates, `date ${i},`));
  new ResizeObserver(() => {
    const W = svg.clientWidth, H = svg.clientHeight, L = 18, R = 128, x = i => L + i / 2 * (W - L - R), y = v => 30 + (.22 - v) / .13 * (H - 70);
    svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
    svg.replaceChildren(
      ...['14 days before', '7', '3'].map((t, i) => draw('text', {x: i ? x(i) : 0, y: H - 4, 'text-anchor': i ? 'middle' : 'start'}, t)),
      ...who.flatMap(([k, key]) => {
        const values = at.map(s => s[key].brier);
        return [draw('polyline', {points: values.map((v, i) => `${x(i)},${y(v)}`).join(' '), fill: 'none', stroke: COLOR[k], 'stroke-width': 4, 'stroke-linejoin': 'round'}),
          ...values.map((v, i) => draw('circle', {cx: x(i), cy: y(v), r: 6, fill: COLOR[k]})),
          ...values.map((v, i) => draw('text', {x: x(i) + (i === 2 ? 14 : 0), y: y(v) + (i === 2 ? 5 : k === 'market' ? 25 : -13), 'text-anchor': i === 2 ? 'start' : 'middle', class: 'strong'},
            (100 * v).toFixed(1) + (i === 2 ? {memory: ' memory', news: ' with news', market: ' market'}[k] : '')))];
      }));
  }).observe(svg);
}

function openQuestions(sealed) {
  const answer = q => q.outcome == null ? [el('span', {className: 'black', textContent: 'Yes/No'}), `by ${short(q.ends)}`] : [q.outcome ? 'Yes' : 'No'];
  const cell = (label, ...inside) => { const td = el('td', {}, ...inside); td.dataset.l = label; return td };
  $('open').tBodies[0].append(...sealed.map(q => el('tr', {},
    el('td', {}, el('a', {href: q.url, textContent: q.question}), el('details', {}, el('summary', {textContent: 'Why'}), q.why)),
    cell('Opus', percent(q.news)), cell('Market', percent(q.market)), cell('Answer', ...answer(q)))));
}

function exampleQuestion({query, decided, cutoff, ordinary, asof}) {
  $('question').textContent = query;
  const when = r => iso(r.date ?? r.capture_time);
  const tag = r => when(r) > decided ? 'after he quit' : when(r) === decided ? 'the day he quit' : '';
  const column = (title, results, className) => el('div', {className}, el('h3', {textContent: title}),
    el('ol', {}, ...results.map(r => el('li', {}, r.title, el('small', {}, `${host(r.url)}, ${day(when(r))} `, ...(tag(r) ? [el('b', {textContent: tag(r)})] : []))))));
  $('example').append(column('No date', ordinary, ''), column(`As of ${long(cutoff)}`, asof, 'cut'));
}

function leaks({markets, headlines, markets_no_cutoff}) {
  const row = (name, {percent: p, of}) => [`${Math.round(p)}%`, `${name}: ${Math.round(p * of / 100)} of ${of.toLocaleString()} pages gave something away`, '#111', p / 100];
  bars($('rates'), [row('No date', markets_no_cutoff.pages_with_leak), row('As of a week before', markets.pages_with_leak)]);
  const {percent: p, of} = headlines.pages_with_leak;
  $('rates-note').append(`The first bar is 30 of the 100 markets, run on an earlier version. Both were measured before search began to show each story once. Searches for 100 news headlines, two days before each came out, gave ${Math.round(p * of / 100)} flagged page in ${of}, and that one has a typo in its date. `,
    el('a', {href: 'https://github.com/findalexli/asof#does-it-leak', textContent: 'How this was measured'}));
}

/* The part of the last ten years that each service covers. */
function reach() {
  const start = Date.parse('2016-08-01'), end = Date.parse('2026-12-25');
  for (const td of document.querySelectorAll('[data-from]')) {
    const bar = el('i');
    bar.style.width = 100 * (end - Date.parse(td.dataset.from + '-01')) / (end - start) + '%';
    td.prepend(el('span', {className: 'reach'}, bar));
  }
}

function size({speed, disk}) {
  const ms = run => Math.round(speed[run].median_ms);
  $('size').textContent = `Common Crawl saved these news pages between August 2016 and December 2026. Text and search index together take ${Math.round((disk.index + disk.text) / 1e9)} GB, and the engine finds the ten best pages in ${ms('second run')} ms, or ${ms('first run')} ms the first time.`;
}

function corpus(months) {
  const svg = $('corpus'), totals = months.map(([, n]) => n), peak = Math.max(...totals);
  const say = i => { $('month').textContent = `${month(months[i][0])}: ${totals[i].toLocaleString()} pages` };
  let columns = [];
  new ResizeObserver(() => {
    const W = svg.clientWidth, H = svg.clientHeight - 28, step = W / months.length;
    columns = totals.map((n, i) => draw('rect', {x: i * step, y: H - n / peak * H, width: Math.max(1, step - (W > 700 ? 2 : .7)), height: n / peak * H, fill: '#111'}));
    const years = months.flatMap(([m], i) => m.endsWith('-01') && (W > 700 || m.slice(0, 4) % 2 === 0) ? [draw('text', {x: i * step, y: H + 22}, m.slice(0, 4))] : []);
    svg.replaceChildren(...columns, ...years);
    say(totals.indexOf(peak));
  }).observe(svg);
  svg.onpointermove = e => {
    const i = Math.min(months.length - 1, Math.max(0, Math.floor((e.clientX - svg.getBoundingClientRect().left) / svg.clientWidth * months.length)));
    columns.forEach((c, n) => c.setAttribute('fill', n === i ? '#d9230f' : '#111'));
    say(i);
  };
  svg.onpointerleave = () => columns.forEach(c => c.setAttribute('fill', '#111'));
}

function wikipedia() {
  const say = (...x) => $('revision').replaceChildren(...x);
  const ask = query => load('https://en.wikipedia.org/w/api.php?' + new URLSearchParams({format: 'json', formatversion: 2, origin: '*', ...query}));
  async function read() {
    const title = $('article').value.trim(), at = $('instant').value;
    say('Looking…');
    try {
      const found = await ask({action: 'query', prop: 'revisions', titles: title, rvlimit: 1, rvstart: at.padEnd(19, ':00') + 'Z', rvprop: 'ids|timestamp'});
      const revision = found.query.pages[0].revisions?.[0];
      if (!revision) return say(`Wikipedia had no article called “${title}” at that moment.`);
      const {parse} = await ask({action: 'parse', oldid: revision.revid, prop: 'text', section: 0});
      const doc = new DOMParser().parseFromString(parse.text, 'text/html');
      doc.querySelectorAll('table,style,sup,.hatnote,.shortdescription,.mw-empty-elt,.ambox').forEach(x => x.remove());
      const lead = [...doc.querySelectorAll('p')].map(p => p.textContent.trim()).filter(t => t.length > 60).slice(0, 2);
      say(...lead.map(t => el('p', {textContent: t})), el('p', {className: 'note'},
        `Saved ${revision.timestamp.replace('T', ' ').replace('Z', ' UTC')}. `, el('a', {href: `https://en.wikipedia.org/w/index.php?oldid=${revision.revid}`, textContent: 'The whole revision'})));
    } catch {
      say('Wikipedia did not answer. Try again.');
    }
  }
  $('fetch').onsubmit = e => { e.preventDefault(); read() };
  const examples = [['ChatGPT a day before it launched', '2022-11-29T00:00'], ['a week after', '2022-12-08T00:00']];
  examples.forEach(([label, at], i) => $('examples').append(i ? ' or ' : '',
    el('button', {type: 'button', className: 'as-link', textContent: label, onclick: () => { $('article').value = 'ChatGPT'; $('instant').value = at; read() }})));
}
