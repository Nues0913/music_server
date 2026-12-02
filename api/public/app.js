import { createUploadClient } from './uploads/client.js';
import { createUploadController } from './uploads/controller.js';
import { createUploadView, bindUploadEvents } from './uploads/view.js';
import { createAdminApi } from './catalog/api.js';
import { bindYoutubeImport } from './catalog/youtube.js';
import { createSongCatalog } from './catalog/songs.js';

const view = createUploadView(document);
const controller = createUploadController(view, createUploadClient());
const unbind = bindUploadEvents(document, controller);
void controller.initialize();
window.addEventListener('pagehide', event => {
  if (!event.persisted) { controller.dispose(); unbind(); }
});

// YouTube import and song editing reuse the same ADMIN_TOKEN input as uploads.
const token = document.getElementById('token');
const api = createAdminApi(token);
bindYoutubeImport(document, api);
const songs = createSongCatalog(document, api);
for (const button of document.querySelectorAll('[data-panel]')) {
  button.addEventListener('click', () => {
    for (const tab of document.querySelectorAll('[data-panel]')) {
      tab.setAttribute('aria-pressed', String(tab === button));
      document.getElementById(tab.dataset.panel).hidden = tab !== button;
    }
    document.getElementById('file-note').hidden = button.dataset.panel !== 'upload-form';
    if (button.dataset.panel === 'catalog' && token.value) songs.loadIfEmpty();
  });
}
