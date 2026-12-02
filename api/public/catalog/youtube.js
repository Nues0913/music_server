const pollInterval = 1500;

/** Submits a YouTube/YouTube Music link and polls the background job until it finishes. */
export function bindYoutubeImport(document, api) {
  const form = document.getElementById('youtube-form');
  const status = document.getElementById('youtube-status');
  const button = form.querySelector('button');
  form.addEventListener('submit', async event => {
    event.preventDefault();
    button.disabled = true;
    try {
      const job = await api('youtube', 'POST', { url: document.getElementById('youtube-url').value.trim() });
      status.textContent = '伺服器正在下載並檢查音檔…';
      for (;;) {
        await new Promise(resolve => setTimeout(resolve, pollInterval));
        const result = await api('youtube/' + job.id);
        if (result.state === 'downloading') continue;
        if (result.state === 'failed') throw new Error(result.message);
        status.textContent = result.state === 'duplicate' ? '曲庫已有這首歌曲。' : '已下載並加入曲庫。';
        break;
      }
    } catch (error) { status.textContent = error.message; }
    finally { button.disabled = false; }
  });
}
