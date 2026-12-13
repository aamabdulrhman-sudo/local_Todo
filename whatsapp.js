const fs = require('fs');
const path = require('path');
const pino = require('pino');
const QRCode = require('qrcode');
const baileys = require('@whiskeysockets/baileys');

const makeWASocket = baileys.default || baileys.makeWASocket;
const {
  useMultiFileAuthState,
  DisconnectReason,
  fetchLatestBaileysVersion,
  Browsers,
  makeCacheableSignalKeyStore,
} = baileys;

const logger = pino({ level: 'silent' });

function normalizePhone(raw) {
  let digits = String(raw || '').replace(/[^\d]/g, '');
  if (!digits) return '';
  if (digits.startsWith('00')) digits = digits.slice(2);
  if (digits.length === 10 && digits.startsWith('05')) {
    digits = '966' + digits.slice(1);
  } else if (digits.length === 9 && digits.startsWith('5')) {
    digits = '966' + digits;
  }
  return digits;
}

function createWhatsAppService(dataDir) {
  const authDir = path.join(dataDir, 'wa_auth');
  let sock = null;
  let reconnectTimer = null;
  let reconnectAttempts = 0;
  let startingPromise = null;
  let manualStop = false;

  const state = {
    status: 'STOPPED', // STOPPED | CONNECTING | QR | PAIRING | CONNECTED | LOGGED_OUT | ERROR
    qrDataUrl: null,
    qrRaw: null,
    pairingCode: null,
    me: null,
    lastError: null,
    updatedAt: Date.now(),
  };

  function setState(patch) {
    Object.assign(state, patch, { updatedAt: Date.now() });
  }

  function clearAuthDir() {
    try {
      fs.rmSync(authDir, { recursive: true, force: true });
    } catch {}
  }

  function hasSavedCreds() {
    return fs.existsSync(path.join(authDir, 'creds.json'));
  }

  function clearReconnect() {
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
  }

  function cleanupSocket() {
    if (!sock) return;
    const old = sock;
    sock = null;
    try {
      old.ev.removeAllListeners('connection.update');
      old.ev.removeAllListeners('creds.update');
    } catch {}
    try {
      old.ws?.close?.();
    } catch {}
  }

  async function startSocket({ fresh = false, pairingPhone = null } = {}) {
    if (startingPromise) return startingPromise;
    startingPromise = (async () => {
      clearReconnect();
      manualStop = false;
      cleanupSocket();

      if (fresh) {
        clearAuthDir();
      }
      if (!fs.existsSync(authDir)) {
        fs.mkdirSync(authDir, { recursive: true });
      }

      setState({
        status: 'CONNECTING',
        qrDataUrl: null,
        qrRaw: null,
        pairingCode: null,
        lastError: null,
      });

      const { state: authState, saveCreds } = await useMultiFileAuthState(authDir);
      let version;
      try {
        const fetched = await fetchLatestBaileysVersion();
        version = fetched.version;
      } catch {
        version = undefined;
      }

      const newSock = makeWASocket({
        version,
        logger,
        auth: {
          creds: authState.creds,
          keys: makeCacheableSignalKeyStore(authState.keys, logger),
        },
        browser: Browsers.ubuntu('Chrome'),
        printQRInTerminal: false,
        markOnlineOnConnect: false,
        syncFullHistory: false,
        generateHighQualityLinkPreview: false,
        connectTimeoutMs: 25000,
        defaultQueryTimeoutMs: 25000,
      });

      sock = newSock;
      newSock.ev.on('creds.update', saveCreds);

      let pairingRequested = false;

      newSock.ev.on('connection.update', async (update) => {
        if (sock !== newSock) return;
        const { connection, lastDisconnect, qr } = update;

        if (qr) {
          // إذا طلبنا كود 8 أرقام نطلبه فور جاهزية الاتصال
          if (pairingPhone && !pairingRequested && !authState.creds.registered) {
            pairingRequested = true;
            try {
              const code = await newSock.requestPairingCode(pairingPhone);
              const formatted = String(code || '')
                .replace(/[^A-Za-z0-9]/g, '')
                .replace(/^(.{4})(.{4})$/, '$1-$2');
              setState({
                status: 'PAIRING',
                pairingCode: formatted || code,
                qrDataUrl: null,
                qrRaw: null,
                lastError: null,
              });
            } catch (e) {
              setState({
                status: 'ERROR',
                lastError: `تعذر استخراج كود الربط: ${e.message}`,
              });
            }
          } else if (!pairingPhone) {
            try {
              const dataUrl = await QRCode.toDataURL(qr, { width: 300, margin: 2 });
              setState({
                status: 'QR',
                qrDataUrl: dataUrl,
                qrRaw: qr,
                pairingCode: null,
                lastError: null,
              });
            } catch (e) {
              setState({ lastError: e.message });
            }
          }
        }

        if (connection === 'open') {
          reconnectAttempts = 0;
          const user = newSock.user || {};
          const rawId = String(user.id || '').split(':')[0].split('@')[0];
          setState({
            status: 'CONNECTED',
            qrDataUrl: null,
            qrRaw: null,
            pairingCode: null,
            lastError: null,
            me: {
              id: rawId,
              name: user.name || '',
            },
          });
          console.log(`✓ واتساب متصل بنجاح (${rawId || 'linked'})`);
        }

        if (connection === 'close') {
          const statusCode =
            lastDisconnect?.error?.output?.statusCode ||
            lastDisconnect?.error?.statusCode ||
            0;
          const errMsg = lastDisconnect?.error?.message || '';

          if (manualStop) {
            setState({ status: 'STOPPED', qrDataUrl: null, qrRaw: null, pairingCode: null });
            return;
          }

          if (statusCode === DisconnectReason.loggedOut) {
            cleanupSocket();
            clearAuthDir();
            setState({
              status: 'LOGGED_OUT',
              qrDataUrl: null,
              qrRaw: null,
              pairingCode: null,
              me: null,
              lastError: 'تم تسجيل الخروج من الجوال — أعد الربط مرة أخرى',
            });
            return;
          }

          // 515 (restartRequired) يحصل طبيعياً فور مسح الـ QR أو إدخال الكود — أعد الاتصال فوراً
          if (statusCode === DisconnectReason.restartRequired) {
            setState({ status: 'CONNECTING', qrDataUrl: null, pairingCode: null });
            reconnectTimer = setTimeout(() => {
              startSocket({ fresh: false }).catch(() => {});
            }, 1000);
            return;
          }

          // إذا كان الجلسة محفوظة مسبقاً أو ما زلنا بانتظار الاتصال: أعد المحاولة بتدرج زمني
          if (hasSavedCreds() && reconnectAttempts < 8) {
            reconnectAttempts++;
            const delay = Math.min(3000 * reconnectAttempts, 20000);
            setState({
              status: 'CONNECTING',
              lastError: errMsg || `انقطع الاتصال (${statusCode}) — جاري إعادة المحاولة...`,
            });
            reconnectTimer = setTimeout(() => {
              startSocket({ fresh: false }).catch(() => {});
            }, delay);
          } else {
            cleanupSocket();
            setState({
              status: 'ERROR',
              qrDataUrl: null,
              pairingCode: null,
              lastError: errMsg || `انتهت مهلة الربط (${statusCode}) — أعد المحاولة`,
            });
          }
        }
      });
    })().finally(() => {
      startingPromise = null;
    });

    return startingPromise;
  }

  async function waitForCondition(predicate, timeoutMs = 15000) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      if (predicate()) return true;
      await new Promise((r) => setTimeout(r, 300));
    }
    return predicate();
  }

  async function initOnBoot() {
    if (hasSavedCreds()) {
      startSocket({ fresh: false }).catch((e) => {
        console.error('WhatsApp auto-reconnect error:', e.message);
      });
    }
  }

  async function requestQr() {
    if (state.status === 'CONNECTED') return getStatus();
    if (state.status === 'QR' && state.qrDataUrl) return getStatus();
    await startSocket({ fresh: !hasSavedCreds() });
    await waitForCondition(
      () => state.status === 'QR' || state.status === 'CONNECTED' || state.status === 'ERROR',
      15000
    );
    return getStatus();
  }

  async function requestPairing(rawPhone) {
    const cleanPhone = normalizePhone(rawPhone);
    if (!cleanPhone || cleanPhone.length < 10) {
      throw new Error('أدخل رقم الجوال المرتبط بواتساب بشكل صحيح (مثال: 05xxxxxxxx أو 9665xxxxxxxx)');
    }
    if (state.status === 'CONNECTED') return getStatus();
    await startSocket({ fresh: true, pairingPhone: cleanPhone });
    await waitForCondition(
      () => state.status === 'PAIRING' || state.status === 'CONNECTED' || state.status === 'ERROR',
      18000
    );
    if (state.status === 'ERROR') {
      throw new Error(state.lastError || 'تعذر استخراج كود الربط');
    }
    if (!state.pairingCode && state.status !== 'CONNECTED') {
      throw new Error('لم يجهز كود الربط بعد — انتظر ثوانٍ وحاول مرة أخرى');
    }
    return getStatus();
  }

  async function logout() {
    manualStop = true;
    clearReconnect();
    const cur = sock;
    try {
      if (cur && state.status === 'CONNECTED') {
        await cur.logout().catch(() => {});
      }
    } catch {}
    cleanupSocket();
    clearAuthDir();
    setState({
      status: 'STOPPED',
      qrDataUrl: null,
      qrRaw: null,
      pairingCode: null,
      me: null,
      lastError: null,
    });
  }

  function close() {
    manualStop = true;
    clearReconnect();
    cleanupSocket();
  }

  async function sendMessage(rawPhone, text) {
    const cleanPhone = normalizePhone(rawPhone);
    if (!cleanPhone || cleanPhone.length < 9) {
      return { ok: false, error: 'رقم الواتساب غير صالح' };
    }
    if (state.status !== 'CONNECTED' || !sock) {
      return { ok: false, error: 'واتساب النظام غير مربوط حالياً — اربطه من تبويب بوابة واتساب أولاً' };
    }
    try {
      let jid = `${cleanPhone}@s.whatsapp.net`;
      try {
        const results = await sock.onWhatsApp(cleanPhone);
        if (Array.isArray(results) && results.length > 0 && results[0].exists && results[0].jid) {
          jid = results[0].jid;
        }
      } catch {}
      await sock.sendMessage(jid, { text: String(text || '') });
      return { ok: true };
    } catch (e) {
      return { ok: false, error: `تعذر إرسال رسالة واتساب: ${e.message}` };
    }
  }

  function getStatus() {
    return {
      provider: 'native',
      status: state.status,
      connected: state.status === 'CONNECTED',
      qrDataUrl: state.qrDataUrl,
      pairingCode: state.pairingCode,
      me: state.me,
      error: state.lastError,
    };
  }

  return {
    initOnBoot,
    requestQr,
    requestPairing,
    logout,
    close,
    sendMessage,
    getStatus,
    normalizePhone,
  };
}

module.exports = { createWhatsAppService, normalizePhone };
