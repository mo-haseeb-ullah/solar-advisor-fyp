'use strict';

(() => {
  const notes = {
    'on-grid': 'On-grid goal · Lower my bill with daytime solar.',
    hybrid: 'Hybrid · Choose essential appliances in Battery Backup to price a battery with your solar plan.',
    'off-grid': 'Off-grid · Check your roof, overnight loads and backup hours. Year-round standalone sizing also needs a low-sun assessment.'
  };
  const notice = document.getElementById('planningGoal');
  function render() {
    const note = notes[SA.ApplianceStore.getPlanningGoal()];
    notice.hidden = !note;
    notice.querySelector('span').textContent = note || '';
  }
  window.addEventListener('pageshow', render);
  window.addEventListener('storage', render);
  render();
})();
