// Phone reminders to move money before bills pull.
const remindApi = (action, data) => serverApi('reminders', action, data);
const canRemind = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
const isApple = () => /iphone|ipad|ipod/i.test(navigator.userAgent) || (/mac/i.test(navigator.platform) && navigator.maxTouchPoints > 1);
const keyBytes = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));

const REMIND_ERR = {
  not_sent: 'The test could not be sent. Turn reminders off and on again.',
  bad_request: 'This browser\'s notifications are not supported. Use the app on your Home Screen.'
};
const remindErrText = e => REMIND_ERR[e.code] || 'That did not work. Check your signal and try again.';

function reminders(notice) {
  return budgetScreen('Reminders', moreMenu, notice, async () => {
    const reg = canRemind() ? await navigator.serviceWorker.getRegistration() : null;
    return { reg, device: reg ? await reg.pushManager.getSubscription() : null, blocked: canRemind() && Notification.permission === 'denied' };
  }, ({ reg, device, blocked }) => {
    const err = el('p', { className: 'err', role: 'alert' });
    const about = el('p', { className: 'hint', textContent: 'You get a notification when an account will not have enough for its next bills. It says how much to move, from where and by when. The check runs each morning. Turn it on once on each phone.' });
    // Working on the button shows the reason here if it fails.
    const act = (cls, text, wait, work) => {
      const b = button(cls, text, async () => {
        err.textContent = ''; b.disabled = true; b.textContent = wait;
        try { await work(); } catch (e) { if (e.message === 'auth') budgetFailed(e, err); else err.textContent = e.text || remindErrText(e); }
        b.disabled = false; b.textContent = text;
      });
      return b;
    };
    if (!reg) return [el('div', { className: 'rec' }, el('b', { textContent: 'Open this from your Home Screen' }), el('p', { textContent: isApple()
      ? 'iPhones only allow notifications from an app on the Home Screen. In Safari, tap Share, then Add to Home Screen. Open Addington Hub from there and come back to this screen.' : 'This browser does not support notifications.' })), about];
    if (blocked) return [el('div', { className: 'rec' }, el('b', { textContent: 'Notifications are blocked' }), el('p', { textContent: 'On your phone, open Settings, then Notifications, then Addington Hub, and allow them. Then come back here.' })), about];
    if (!device) return [about, act('', 'Turn on for this phone', 'Turning on…', async () => {
      // The phone only asks when this comes straight from the tap.
      if (await Notification.requestPermission() !== 'granted') throw Object.assign(new Error('no'), { text: 'Notifications were not allowed, so nothing was turned on.' });
      const { key } = await remindApi('key');
      const made = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(key) });
      try { await remindApi('on', { device: made.toJSON() }); } catch (e) { await made.unsubscribe().catch(() => {}); throw e; }
      reminders('Reminders are on for this phone.');
    }), err];
    return [el('div', { className: 'rec' }, el('b', { textContent: 'On for this phone' })), about,
      act('', 'Send a test', 'Sending…', async () => { await remindApi('test', { endpoint: device.endpoint }); err.textContent = ''; reminders('Sent. It should show up in a few seconds.'); }), err,
      act('quiet', 'Turn off for this phone', 'Turning off…', async () => { await remindApi('off', { endpoint: device.endpoint }); await device.unsubscribe(); reminders('Reminders are off for this phone.'); })];
  }, 'more');
}

// The moves needed before the next payday, at the top of Bills.
async function movesCard(box, accounts) {
  try {
    const { moves } = await remindApi('moves');
    if (!box.isConnected || !moves.length) return;
    const times = moves.map(m => (byId(accounts, m.account) || {}).balance_at).filter(Boolean).sort();
    box.replaceChildren(group('Money to move', moves.map(m => row({ title: m.title, small: [m.body], icon: 'swap' })), '', times.length ? 'Uses bank balances from ' + agoText(times[0]) + '. Open Bank accounts to refresh them.' : ''));
  } catch (e) { /* The bills are still listed. */ }
}

// A tapped notification opens Bills.
function openFromNotice(where) { if (where === 'bills' && token) { if (budgetSession) billsCalendar(); else showBudget(); } }
