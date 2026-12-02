const fields = { title: '歌名', artist: '歌手／演出者', album: '專輯', genre: '曲風', year: '發行年份', trackNumber: '曲序' };
const numericFields = new Set(['year', 'trackNumber']);

/** Search, edit and delete songs. Every value from the server is rendered with textContent. */
export function createSongCatalog(document, api) {
  const byId = id => document.getElementById(id);
  const rows = byId('catalog-rows');
  const more = byId('more-songs');
  const notice = byId('catalog-status');
  let cursor = null;
  let query = '';
  let loading = false;

  function inputField(text, value, required, numeric = false) {
    const label = document.createElement('label');
    label.textContent = text;
    const input = document.createElement('input');
    if (numeric) {
      input.type = 'number';
      input.min = 1;
      input.max = 9999;
    } else input.maxLength = 500;
    input.value = value || '';
    input.required = required;
    label.append(input);
    return { label, input };
  }

  function songRow(song) {
    const row = document.createElement('li');
    const details = document.createElement('details');
    const summary = document.createElement('summary');
    const heading = document.createElement('strong');
    const credit = document.createElement('span');
    const updateSummary = () => {
      heading.textContent = song.title;
      credit.textContent = [song.artist, song.album].filter(Boolean).join(' · ');
    };
    summary.append(heading, credit);
    updateSummary();
    const form = document.createElement('form');
    const grid = document.createElement('div');
    grid.className = 'fields';
    const controls = new Map();
    for (const [key, label] of Object.entries(fields)) {
      const field = inputField(label, song[key], key === 'title', numericFields.has(key));
      grid.append(field.label);
      controls.set(key, field.input);
    }
    const actions = document.createElement('div');
    actions.className = 'actions';
    const save = document.createElement('button');
    save.textContent = '儲存修改';
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.textContent = '刪除歌曲';
    remove.className = 'danger';
    const message = document.createElement('p');
    message.setAttribute('role', 'status');
    if (song.status === 'disabled') message.textContent = '已停用';
    if (song.status === 'deleting') message.textContent = '刪除尚未完成，可重試刪除';
    actions.append(save, remove);
    form.append(grid, actions, message);
    details.append(summary, form);
    row.append(details);
    const setBusy = busy => {
      save.disabled = busy || song.status === 'deleting';
      for (const input of controls.values()) input.disabled = save.disabled;
      remove.disabled = busy;
    };
    setBusy(false);
    form.addEventListener('submit', async event => {
      event.preventDefault();
      setBusy(true);
      try {
        const changes = {};
        for (const [key, input] of controls) {
          const text = input.value.trim();
          const value = input.type === 'number' && text ? Number(text) : text || null;
          if (value !== (song[key] ?? null)) changes[key] = value;
        }
        if (Object.keys(changes).length) {
          await api('songs/' + song.id, 'PATCH', changes);
          Object.assign(song, changes);
          updateSummary();
        }
        message.textContent = '修改已儲存。';
      } catch (error) { message.textContent = error.message; }
      finally { setBusy(false); }
    });
    remove.addEventListener('click', async () => {
      if (!document.defaultView.confirm('永久刪除「' + song.title + '」及其音檔？此動作無法復原。')) return;
      setBusy(true);
      try {
        await api('songs/' + song.id, 'DELETE');
        row.remove();
        notice.textContent = '已刪除「' + song.title + '」。';
      } catch (error) { message.textContent = error.message; }
      finally { setBusy(false); }
    });
    return row;
  }

  async function load(append) {
    if (loading) return;
    loading = true;
    const button = byId('catalog-search').querySelector('button');
    more.disabled = button.disabled = true;
    const search = append ? query : byId('song-query').value.trim();
    notice.textContent = '正在讀取曲庫…';
    try {
      const params = new URLSearchParams({ query: search });
      if (append && cursor) params.set('cursor', cursor);
      const page = await api('songs?' + params);
      if (!append) rows.replaceChildren();
      rows.append(...page.items.map(songRow));
      query = search;
      cursor = page.nextCursor;
      more.hidden = !cursor;
      notice.textContent = rows.childElementCount ? '已載入 ' + rows.childElementCount + ' 首歌曲。' : '找不到符合的歌曲。';
    } catch (error) { notice.textContent = error.message; }
    finally { loading = false; more.disabled = button.disabled = false; }
  }

  byId('catalog-search').addEventListener('submit', event => { event.preventDefault(); void load(false); });
  more.addEventListener('click', () => void load(true));
  return { loadIfEmpty() { if (!rows.childElementCount) void load(false); } };
}
