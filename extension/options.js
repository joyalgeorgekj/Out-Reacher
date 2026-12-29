const $ = (id) => document.getElementById(id);
chrome.storage.local.get({ api: 'http://localhost:4321', key: '1', dry: true, on: true }).then((c) => {
  $('api').value = c.api; $('key').value = c.key; $('dry').checked = c.dry; $('on').checked = c.on;
});
$('save').onclick = async () => {
  await chrome.storage.local.set({ api: $('api').value.trim().replace(/\/+$/, ''), key: $('key').value || '1', dry: $('dry').checked, on: $('on').checked });
  $('msg').textContent = 'Saved';
};
