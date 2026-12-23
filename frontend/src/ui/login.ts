// Вікно входу. Головний шлях — «Київ Цифровий»: на платформі із сервером браузер іде на сторінку входу міста (backend/app/oidc.py),
// у статичній версії замість неї навчальне вікно з вигаданими профілями. Тестовий вхід за псевдонімом — нижче.
import { api, auth, STATIC, type Provider, type User } from '../api';
import { esc, state, toast } from '../state';

const PROFILES = ['1', '2', '3'];
const RESULT: Record<string, string> = {
  denied: 'Вхід скасовано.',
  expired: 'Вхід тривав задовго. Спробуйте ще раз.',
  unavailable: 'Сервер входу не відповідає. Спробуйте пізніше.',
};

export const isSandbox = (provider: string | null | undefined) => provider === 'kyiv_digital_sandbox';

function signIn(r: { token: string; user: User }) { auth.token = r.token; state.user = r.user; }

/** Повернення зі сторінки входу міста (?login=…): забирає сесію, прибирає позначку з адреси. true — людина щойно входила. */
export async function finishLogin(): Promise<boolean> {
  const url = new URL(location.href), result = url.searchParams.get('login');
  if (!result) return false;
  url.searchParams.delete('login');
  history.replaceState(null, '', url);
  if (result === 'ok') {
    try { signIn(await api.session()); toast('Ви увійшли.'); } catch { toast('Не вдалося завершити вхід. Спробуйте ще раз.'); }
  } else toast(RESULT[result] ?? 'Вхід не вдався. Спробуйте ще раз.');
  return true;
}

const cityHtml = (p: Provider) => `<button class="kd primary" ${p.available ? '' : 'disabled'}>Увійти через «Київ Цифровий»</button>
  <p class="hint">Місто підтверджує, що за профілем стоїть одна людина. Двійник отримує лише знеособлений номер: без імені, телефону й адреси.</p>
  ${p.available ? '' : `<p class="note">${esc(p.note ?? '')}</p>`}
  ${p.sandbox ? '<p class="note"><b>Пілот.</b> Місто ще не під’єднало двійник, тому вхід іде через навчальний сервер із вигаданими профілями. Справжні дані не потрібні.</p>' : ''}`;

const devHtml = (open: boolean) => `<details${open ? ' open' : ''}><summary>Тестовий вхід за псевдонімом</summary>
  <label>Псевдонім <input id="lg-alias" maxlength="40" placeholder="Мешканка Оболоні"/></label>
  <label>Роль <select id="lg-role"><option value="resident">мешканець</option><option value="official">посадовець (щоб побачити розгляд)</option></select></label>
  <button id="lg-go">Увійти з псевдонімом</button></details>`;

const sandboxHtml = `<h2>Навчальний сервер входу</h2>
  <p class="note">Це не «Київ Цифровий». Тут немає справжніх облікових записів: оберіть вигаданий профіль, щоб побачити, як працюватиме вхід.</p>
  ${PROFILES.map((n) => `<button class="who" data-profile="test-${n}">Тестовий профіль ${n}</button>`).join('')}
  <button class="link" id="lg-back">Скасувати вхід</button>`;

/** beforeLeave — зберегти незавершене: справжній вхід веде зі сторінки. Повертає true, якщо людина увійшла в цьому вікні. */
export async function openLogin(beforeLeave: () => void): Promise<boolean> {
  const providers = await api.providers(), city = providers.find((p) => p.id === 'kyiv_digital'), dev = providers.some((p) => p.id === 'dev');
  const dlg = document.createElement('dialog');
  dlg.className = 'login';
  document.body.appendChild(dlg);
  return new Promise((done) => {
    dlg.addEventListener('close', () => { dlg.remove(); done(!!state.user); });
    const enter = async (r: Promise<{ token: string; user: User }>) => { try { signIn(await r); dlg.close(); } catch (e: any) { toast(e.message); } };
    const start = () => {
      dlg.innerHTML = `<h2>Вхід</h2>${city ? cityHtml(city) : ''}${dev ? devHtml(!city?.available) : ''}
        ${STATIC ? '<p class="hint">У цій версії все лишається тільки у вашому браузері.</p>' : ''}<form method="dialog"><button class="link">Скасувати</button></form>`;
      dlg.querySelector<HTMLButtonElement>('.kd')?.addEventListener('click', () => {
        if (STATIC) return sandbox();
        beforeLeave();
        location.assign(`/api/auth/kyiv-digital/login?back=${encodeURIComponent(location.pathname + location.search + location.hash)}`);
      });
      dlg.querySelector('#lg-go')?.addEventListener('click', () => {
        const alias = dlg.querySelector<HTMLInputElement>('#lg-alias')!.value.trim();
        if (alias.length < 2) { toast('Вкажіть псевдонім'); return; }
        void enter(api.devLogin(alias, dlg.querySelector<HTMLSelectElement>('#lg-role')!.value));
      });
    };
    const sandbox = () => {
      dlg.innerHTML = sandboxHtml;
      dlg.querySelectorAll<HTMLElement>('[data-profile]').forEach((b) => b.addEventListener('click', () => void enter(api.sandboxLogin(b.dataset.profile!))));
      dlg.querySelector<HTMLButtonElement>('#lg-back')!.onclick = start;
      dlg.querySelector<HTMLElement>('[data-profile]')!.focus();
    };
    start();
    dlg.showModal();
  });
}
