const config = require('./config');
const state = require('./state');
const utils = require('./utils');

async function handleGroupParticipantsUpdate(update) {
    const { id: groupId, participants, action } = update;

    if (action === 'add') {
        try {
            const welcomeText = state.store.welcomeMessages[groupId] || '';
            if (welcomeText.trim()) {
                await utils.sendText(groupId, welcomeText);
            }
        } catch (error) {
            console.error('Failed to send welcome message:', error);
        }
    }
}

async function handleNonCommandMessage(context) {
    if (!context.body) {
        return;
    }

    const isFromMe = context.isFromMe;
    let senderIsAdmin = false;

    if (context.isGroup) {
        try {
            const metadata = await state.sock.groupMetadata(context.chatId);
            const admins = metadata.participants.filter(p => p.admin !== null).map(p => utils.getBaseUserId(p.id));
            senderIsAdmin = admins.includes(utils.getBaseUserId(context.senderId));
            context.metadata = metadata;
        } catch (_) {
            senderIsAdmin = false;
        }
    }

    if (senderIsAdmin) {
        return;
    }

    if (context.isGroup && state.store.antiSpamChats[context.chatId] && !senderIsAdmin) {
        const settings = state.store.antiSpamSettings[context.chatId] || { maxMessages: 5, windowSeconds: 5 };
        const userId = utils.getBaseUserId(context.senderId);
        const key = `${context.chatId}:${userId}`;
        const now = Date.now();
        const window = settings.windowSeconds * 1000;

        if (!state.spamTracker.has(key)) {
            state.spamTracker.set(key, []);
        }

        const timestamps = state.spamTracker.get(key).filter(t => now - t < window);
        timestamps.push(now);
        state.spamTracker.set(key, timestamps);

        if (timestamps.length > settings.maxMessages) {
            const warnKey = `${context.chatId}:${userId}`;
            state.store.userWarnings[warnKey] = (state.store.userWarnings[warnKey] || 0) + 1;
            utils.saveStore();
            const warnCount = state.store.userWarnings[warnKey];
            await context.send(
                `🚫 @${utils.getBaseUserId(context.senderId)}, slow down! Sending too many messages. (Warning ${warnCount}/3)`,
                { mentions: [context.senderId] }
            );
            if (warnCount >= 3) {
                try {
                    await state.sock.groupParticipantsUpdate(context.chatId, [context.senderId], 'remove');
                    state.store.userWarnings[warnKey] = 0;
                    utils.saveStore();
                } catch (_) { /* ignore kick failure if bot is not admin */ }
            }
            return;
        }
    }

    if (context.isGroup && state.store.antiLinkChats[context.chatId] && utils.hasLink(context.body)) {
        const senderName = utils.getSenderName(context.rawMessage, context.metadata);
        try {
            await state.sock.sendMessage(context.chatId, { delete: context.rawMessage.key });
        } catch (_) { /* ignore */ }
        await context.send(`⚠️ ${senderName}, links are not allowed here.`, {
            mentions: [context.senderId]
        });
        return;
    }

    if (context.isGroup && state.store.wordFilters[context.chatId]?.length && !senderIsAdmin) {
        const filters = state.store.wordFilters[context.chatId] || [];
        const matched = filters.find((word) =>
            new RegExp(`\\b${word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(context.body)
        );
        if (matched) {
            const senderName = utils.getSenderName(context.rawMessage, context.metadata);
            try {
                await state.sock.sendMessage(context.chatId, { delete: context.rawMessage.key });
            } catch (_) { /* ignore delete failure */ }
            await context.send(`🚫 ${senderName}, that word is not allowed here.`, {
                mentions: [context.senderId]
            });
            return;
        }
    }

    if (context.isGroup && state.store.autoPromoEnabled[context.chatId] && !senderIsAdmin) {
        const userId = utils.getBaseUserId(context.senderId);
        if (!state.store.messageMilestones[context.chatId]) {
            state.store.messageMilestones[context.chatId] = {};
        }
        const prev = state.store.messageMilestones[context.chatId][userId] || 0;
        const next = prev + 1;
        state.store.messageMilestones[context.chatId][userId] = next;
        utils.saveStore();
        const hit = state.store.autoPromoThresholds.find((t) => prev < t && next >= t);
        if (hit) {
            try {
                await state.sock.groupParticipantsUpdate(context.chatId, [context.senderId], 'promote');
                await context.send(
                    `🎉 @${userId} just reached ${hit} messages and has been promoted to admin!`,
                    { mentions: [context.senderId] }
                );
            } catch (_) { /* ignore if bot is not admin */ }
        }
    }

    // Train-word auto-reply: DMs only — never in groups
    if (context.isGroup) {
        return;
    }
    if (state.store.keywordTriggers?.length) {
        const lowered = context.body.toLowerCase();
        // Per-person trigger first, then general trigger as fallback
        const matched =
            state.store.keywordTriggers.find(t => lowered.includes(t.keyword) && t.chatId === context.chatId)
            || state.store.keywordTriggers.find(t => lowered.includes(t.keyword) && !t.chatId);
        if (matched) {
            const replies = matched.replies || (matched.reply ? [matched.reply] : []);
            const reply = replies[Math.floor(Math.random() * replies.length)];
            await context.reply(reply);
            return;
        }
    }
}

module.exports = {
    handleGroupParticipantsUpdate,
    handleNonCommandMessage
};
