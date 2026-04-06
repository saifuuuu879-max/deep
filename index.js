const { default: makeWASocket, useMultiFileAuthState, DisconnectReason, downloadMediaMessage } = require('@whiskeysockets/baileys');
const qrcode = require('qrcode-terminal');
const pino = require('pino');
const axios = require('axios');
const fs = require('fs');
const path = require('path');

// ========== CONFIG ==========
const AI_API_KEY = process.env.FIVE_AIR_API_KEY || 'z-ai/glm-4.5-air:free';
const AI_ENDPOINT = 'https://api.5air.chat/v1/chat/completions';
const BOT_OWNER = 'SAIF ULLAH';

let recentStatuses = [];

// ========== AI FUNCTION ==========
async function getAIResponse(msg) {
    try {
        const res = await axios.post(AI_ENDPOINT, {
            model: 'glm-4.5-air',
            messages: [{ role: 'user', content: msg }],
            max_tokens: 300
        }, {
            headers: { 'Authorization': `Bearer ${AI_API_KEY}`, 'Content-Type': 'application/json' },
            timeout: 15000
        });
        return res.data.choices[0].message.content;
    } catch (e) {
        return "AI busy. Try again.";
    }
}

// ========== FAKE TYPING/RECORDING ==========
const fakeTyping = async (sock, jid, ms = 2000) => { await sock.sendPresenceUpdate('composing', jid); await new Promise(r => setTimeout(r, ms)); };
const fakeRecording = async (sock, jid, ms = 1500) => { await sock.sendPresenceUpdate('recording', jid); await new Promise(r => setTimeout(r, ms)); };

// ========== DOWNLOAD STATUS ==========
async function downloadStatus(sock, statusMsg) {
    try {
        const buffer = await downloadMediaMessage(statusMsg, 'buffer', {});
        if (!buffer) return null;
        const isImg = !!statusMsg.message?.imageMessage;
        const ext = isImg ? '.jpg' : '.mp4';
        const fname = `status_${Date.now()}${ext}`;
        const dir = path.join(__dirname, 'temp');
        if (!fs.existsSync(dir)) fs.mkdirSync(dir);
        const fpath = path.join(dir, fname);
        fs.writeFileSync(fpath, buffer);
        return { buffer, fpath, isImg };
    } catch (e) { return null; }
}

// ========== DOWNLOAD VIEW-ONCE ==========
async function downloadViewOnce(sock, quotedMsg) {
    try {
        let real = quotedMsg.message?.viewOnceMessageV2?.message || quotedMsg.message?.viewOnceMessage?.message;
        if (!real) return null;
        const fake = { key: { remoteJid: 'dummy', id: 'dummy' }, message: real };
        const buffer = await downloadMediaMessage(fake, 'buffer', {});
        const isImg = !!real.imageMessage;
        const ext = isImg ? '.jpg' : '.mp4';
        const fname = `vo_${Date.now()}${ext}`;
        const dir = path.join(__dirname, 'temp');
        if (!fs.existsSync(dir)) fs.mkdirSync(dir);
        const fpath = path.join(dir, fname);
        fs.writeFileSync(fpath, buffer);
        return { buffer, fpath, isImg };
    } catch (e) { return null; }
}

// ========== SHORT MENU ==========
async function sendMenu(sock, jid) {
    await sock.sendMessage(jid, { text: `🤖 *SAIF BOT* | SHORT CMDS
.m - Menu
.o - Owner
.a <text> - AI Chat
.sl - Status List
.sd <num> - DL Status
.vo - Reply to view-once
✅ Fake Typing/Recording` });
}

// ========== MAIN BOT ==========
async function startBot() {
    const { state, saveCreds } = await useMultiFileAuthState('session_data');
    const sock = makeWASocket({ auth: state, printQRInTerminal: false, logger: pino({ level: 'silent' }) });

    sock.ev.on('connection.update', (u) => {
        if (u.qr) { console.clear(); qrcode.generate(u.qr, { small: true }); }
        if (u.connection === 'open') console.log('✅ BOT ONLINE | Owner: SAIF ULLAH | Short Commands Active');
        if (u.connection === 'close') startBot();
    });
    sock.ev.on('creds.update', saveCreds);

    // Capture statuses
    sock.ev.on('messages.upsert', ({ messages }) => {
        const m = messages[0];
        if (m?.message && m.key.remoteJid === 'status@broadcast') {
            recentStatuses.unshift({ msg: m, ts: Date.now() });
            if (recentStatuses.length > 30) recentStatuses.pop();
        }
    });

    // Message handler
    sock.ev.on('messages.upsert', async ({ messages }) => {
        const m = messages[0];
        if (!m.message || m.key.remoteJid === 'status@broadcast' || m.key.fromMe) return;
        const jid = m.key.remoteJid;
        let text = m.message.conversation || m.message.extendedTextMessage?.text || '';
        text = text.trim();

        // ----- SHORT COMMANDS -----
        if (text === '.m') return sendMenu(sock, jid);
        if (text === '.o') return sock.sendMessage(jid, { text: `👑 Owner: ${BOT_OWNER}\n✅ Status DL | ViewOnce DL | AI` });
        if (text.startsWith('.a ')) {
            const query = text.slice(3);
            if (!query) return sock.sendMessage(jid, { text: 'Usage: .a hello' });
            await fakeRecording(sock, jid, 1000);
            await fakeTyping(sock, jid, 2000);
            const reply = await getAIResponse(query);
            return sock.sendMessage(jid, { text: reply });
        }
        if (text === '.sl') {
            if (!recentStatuses.length) return sock.sendMessage(jid, { text: 'No statuses yet.' });
            let list = '*Status List:*\n';
            recentStatuses.forEach((s, i) => {
                const type = s.msg.message?.imageMessage ? '📷' : s.msg.message?.videoMessage ? '🎥' : '?';
                list += `${i+1}. ${type} ${new Date(s.ts).toLocaleTimeString()}\n`;
            });
            list += '\n.sd <num>';
            return sock.sendMessage(jid, { text: list });
        }
        if (text.startsWith('.sd ')) {
            const idx = parseInt(text.split(' ')[1]) - 1;
            if (isNaN(idx) || !recentStatuses[idx]) return sock.sendMessage(jid, { text: 'Invalid number. Use .sl' });
            await sock.sendMessage(jid, { text: 'Downloading...' });
            const dl = await downloadStatus(sock, recentStatuses[idx].msg);
            if (dl) {
                if (dl.isImg) await sock.sendMessage(jid, { image: dl.buffer, caption: 'Status Image' });
                else await sock.sendMessage(jid, { video: dl.buffer, caption: 'Status Video' });
                fs.unlinkSync(dl.fpath);
            } else await sock.sendMessage(jid, { text: 'Download failed' });
            return;
        }
        if (text === '.vo') {
            const quoted = m.message?.extendedTextMessage?.contextInfo?.quotedMessage;
            if (!quoted) return sock.sendMessage(jid, { text: 'Reply to a view-once msg with .vo' });
            const dl = await downloadViewOnce(sock, { message: quoted });
            if (dl) {
                if (dl.isImg) await sock.sendMessage(jid, { image: dl.buffer, caption: 'ViewOnce Image' });
                else await sock.sendMessage(jid, { video: dl.buffer, caption: 'ViewOnce Video' });
                fs.unlinkSync(dl.fpath);
            } else await sock.sendMessage(jid, { text: 'Failed. Not a view-once?' });
            return;
        }

        // ----- NORMAL AI CHAT (with fake typing/recording) -----
        if (text.length > 0) {
            await fakeRecording(sock, jid, 800);
            await fakeTyping(sock, jid, 1500);
            const aiReply = await getAIResponse(text);
            await sock.sendMessage(jid, { text: aiReply });
        }
    });
}

startBot().catch(console.error);
