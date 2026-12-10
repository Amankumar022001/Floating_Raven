(() => {
    const api = async (method, args = {}, write = false) => {
        const url = '/api/method/raven.api.' + method;
        const response = await fetch(write ? url : url + '?' + new URLSearchParams(args), write ? {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-Frappe-CSRF-Token': frappe.csrf_token },
            body: JSON.stringify(args),
        } : {});
        if (!response.ok) throw new Error(method);
        return (await response.json()).message;
    };

    function details(value) {
        if (typeof value !== 'string') return value || {};
        try { return JSON.parse(value) || {}; }
        catch { return {}; }
    }

    function excerpt(message) {
        return (message.content || '').trim() || (message.message_type === 'Text' ? '' : message.message_type) || '';
    }

    function escapeHTML(text) {
        return text.replace(/[&<>"']/g, character => ({
            '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
        })[character]);
    }

    function bindChatTab(root, launcher, user, togglePanel) {
        const storageKey = 'raven_chat:tab:' + user;
        let position = { side: 'right', height: 0.5 };
        try {
            const saved = JSON.parse(localStorage.getItem(storageKey));
            if (saved && ['left', 'right'].includes(saved.side) && Number.isFinite(saved.height)) {
                position = { side: saved.side, height: Math.max(0, Math.min(1, saved.height)) };
            }
        } catch {
            // The tab still works when browser storage is unavailable.
        }

        function positionBesideNavigation() {
            // Below the Desk breakpoint, navigation opens as a temporary drawer.
            let edge = 0;
            if (window.matchMedia('(min-width: 768px)').matches) {
                const sidebar = document.querySelector('.body-sidebar-container');
                const dock = document.querySelector('body.dock-pinned #desk-dock');
                edge = Math.max(0, sidebar?.getBoundingClientRect().right || 0, dock?.getBoundingClientRect().right || 0);
            }
            root.style.setProperty('--rdc-left-offset', (edge ? Math.ceil(edge) + 12 : 0) + 'px');
        }

        function place({ side, height }) {
            if (side === 'left' && root.dataset.side !== side) positionBesideNavigation();
            root.dataset.side = side;
            root.style.setProperty('--rdc-tab-height', height * 100 + 'dvh');
        }

        function save(next) {
            position = next;
            place(position);
            try { localStorage.setItem(storageKey, JSON.stringify(position)); }
            catch { /* Position is retained for the current page. */ }
        }

        let pointer;
        let dragged = false;
        launcher.addEventListener('pointerdown', event => {
            if (event.button !== 0 || !event.isPrimary) return;
            dragged = false;
            pointer = { id: event.pointerId, x: event.clientX, y: event.clientY, offset: event.clientY -
                (launcher.getBoundingClientRect().top + launcher.offsetHeight / 2) };
            launcher.setPointerCapture(event.pointerId);
        });

        function dropPosition(event) {
            return {
                side: event.clientX < window.innerWidth / 2 ? 'left' : 'right',
                height: Math.max(0, Math.min(1, (event.clientY - pointer.offset) / window.innerHeight)),
            };
        }

        launcher.addEventListener('pointermove', event => {
            if (event.pointerId !== pointer?.id) return;
            if (!dragged && Math.hypot(event.clientX - pointer.x, event.clientY - pointer.y) < 8) return;
            dragged = true;
            root.classList.add('rdc-dragging');
            place(dropPosition(event));
        });
        launcher.addEventListener('pointerup', event => {
            if (event.pointerId !== pointer?.id) return;
            if (dragged) save(dropPosition(event));
            pointer = undefined;
            root.classList.remove('rdc-dragging');
        });
        launcher.addEventListener('lostpointercapture', event => {
            if (event.pointerId !== pointer?.id) return;
            pointer = undefined;
            root.classList.remove('rdc-dragging');
            place(position);
        });
        launcher.onclick = event => {
            if (!dragged || event.detail === 0) togglePanel();
            dragged = false;
        };
        const navigationObserver = new ResizeObserver(positionBesideNavigation);
        for (const navigation of document.querySelectorAll('.body-sidebar-container, #desk-dock')) {
            navigationObserver.observe(navigation);
        }
        window.addEventListener('resize', positionBesideNavigation);
        new MutationObserver(positionBesideNavigation).observe(document.body, {
            attributes: true, attributeFilter: ['class'],
        });
        place(position);
    }

    async function mount() {
        const user = frappe.session.user;
        if (!user || user === 'Guest' || document.querySelector('.raven-desk-chat')) return;

        const profile = await api('raven_users.get_current_raven_user').catch(() => null);
        if (Number(profile?.enabled) !== 1 || document.querySelector('.raven-desk-chat')) return;

        const root = document.createElement('aside');
        root.className = 'raven-desk-chat';
        root.setAttribute('aria-label', 'Raven chat');
        root.innerHTML = `
            <div class="rdc-toast" hidden>
                <button type="button" data-chat="notice"></button><button type="button" data-chat="dismiss" aria-label="Dismiss notification">&times;</button>
            </div>
            <section class="rdc-panel" id="raven-desk-chat-panel" aria-labelledby="raven-desk-chat-title" hidden>
                <header><button type="button" data-chat="back" aria-label="Back to conversations" hidden>&lsaquo;</button>
                    <h2 id="raven-desk-chat-title">Chats</h2>
                    <button type="button" class="rdc-new" data-chat="new">+ New chat</button>
                    <button type="button" data-chat="close" aria-label="Close chat">&times;</button>
                </header>
                <input class="rdc-search" data-chat="search" type="search" placeholder="Search conversations or coworkers" aria-label="Search conversations or coworkers">
                <div class="rdc-list"></div>
                <div class="rdc-messages" aria-label="Recent messages" hidden></div>
                <div class="rdc-status" role="status"></div>
                <form class="rdc-composer" hidden><input data-chat="draft" aria-label="Message" placeholder="Write a message" autocomplete="off" required maxlength="8000"><button type="submit">Send</button></form>
            </section>
            <button class="rdc-launcher" type="button" aria-label="Raven" title="Open Raven or drag to move" aria-expanded="false" aria-controls="raven-desk-chat-panel">
                <svg viewBox="0 0 28 28" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M23.5 13.2a9.5 9.5 0 0 1-9.8 9.3 10 10 0 0 1-3.4-.6l-5.5 1.7 1.5-4.9a9 9 0 0 1-1.7-5.5 9.5 9.5 0 0 1 9.5-9.3 9.5 9.5 0 0 1 9.4 9.3Z"/><path d="M10 13.3h8"/></svg><span class="rdc-label" aria-hidden="true">Raven</span><span class="rdc-badge" hidden></span>
            </button>`;
        document.body.append(root);
        const find = selector => root.querySelector(selector);
        const control = name => find('[data-chat="' + name + '"]');
        const panel = find('.rdc-panel');
        const launcher = find('.rdc-launcher');
        const search = control('search');
        const draft = control('draft');
        const composer = find('form');
        const send = composer.querySelector('button');
        const list = find('.rdc-list');
        const stream = find('.rdc-messages');
        const status = find('.rdc-status');
        const toast = find('.rdc-toast');
        const notice = control('notice');
        const drafts = new Map();
        let directory = [];
        let channels = [];
        let counts = new Map();
        let active;
        let choosing = false;
        let viewRevision = 0;
        let latestRefresh = 0;
        let latestLoad = 0;
        let posting = false;
        let pendingRefresh;
        let pendingLoad;
        let toastTimer;
        let panelMotion;

        const showError = text => { status.textContent = text; };
        const title = channel => channel.full_name || channel.peer_user_id || 'Direct message';
        const channelById = id => channels.find(channel => channel.name === id);
        const isPanelOpen = () => launcher.getAttribute('aria-expanded') === 'true';
        const visible = () => isPanelOpen() && !document.hidden;

        function setPanelOpen(open) {
            if (open === isPanelOpen()) return;
            const animate = !window.matchMedia('(prefers-reduced-motion: reduce)').matches && typeof panel.animate === 'function';
            const rest = { opacity: 1, transform: 'none' };
            const edge = {
                opacity: 0,
                transform: 'translateX(' + (root.dataset.side === 'left' ? '-16px' : '16px') + ') scale(0.985)',
            };
            let start = open ? edge : rest;
            if (panelMotion) {
                if (animate) {
                    const style = getComputedStyle(panel);
                    start = { opacity: Number(style.opacity), transform: style.transform };
                }
                panelMotion.cancel();
                panelMotion = undefined;
            }

            launcher.setAttribute('aria-expanded', String(open));
            panel.inert = !open;
            if (!animate) {
                panel.hidden = !open;
                return;
            }

            panel.hidden = false;
            const motion = panel.animate([start, open ? rest : edge], {
                duration: open ? 220 : 170,
                easing: open ? 'cubic-bezier(0.2, 0.75, 0.25, 1)' : 'cubic-bezier(0.4, 0, 0.8, 0.55)',
                fill: 'both',
            });
            panelMotion = motion;
            motion.onfinish = () => {
                if (panelMotion !== motion) return;
                panel.hidden = !open;
                panelMotion = undefined;
                motion.cancel();
            };
        }

        function renderList() {
            const query = search.value.trim().toLowerCase();
            const matching = choosing ? [] : channels.filter(channel =>
                [title(channel), channel.peer_user_id].some(value => value?.toLowerCase().includes(query)));
            const peers = new Set(channels.map(channel => channel.peer_user_id));
            const people = choosing || query ? directory.filter(person => person.enabled && person.type === 'User' &&
                person.name !== user && (choosing || !peers.has(person.name)) &&
                [person.full_name, person.name].some(value => value?.toLowerCase().includes(query))) : [];
            const focusedRow = list.contains(document.activeElement) ? document.activeElement.dataset.rowKey : undefined;
            const previousScroll = list.scrollTop;
            list.replaceChildren();
            for (const channel of matching) {
                const time = channel.last_message_timestamp ? frappe.datetime.str_to_user(channel.last_message_timestamp) : '';
                const subtitle = [excerpt(details(channel.last_message_details)), time].filter(Boolean).join(' \u00b7 ');
                addRow('channel:' + channel.name, title(channel), subtitle, counts.get(channel.name), () => openChannel(channel));
            }
            for (const person of people) {
                addRow('person:' + person.name, person.full_name || person.name, choosing ? person.name : 'Start a conversation', 0, () => startChat(person));
            }
            if (!list.childElementCount) {
                if (choosing) list.textContent = query ? 'No matching coworkers.' : 'No coworkers available in Raven.';
                else list.textContent = query ? 'No matching people or conversations.' : 'Select New chat to start a conversation.';
            }
            list.scrollTop = previousScroll;
            if (focusedRow) {
                const replacement = [...list.children].find(row => row.dataset.rowKey === focusedRow);
                (replacement || search).focus({ preventScroll: true });
            }
        }

        function addRow(key, name, subtitle, unread, action) {
            const row = document.createElement('button');
            row.type = 'button';
            row.dataset.rowKey = key;
            row.innerHTML = '<span class="rdc-avatar"></span><span><strong></strong><small></small></span><span class="rdc-count"></span>';
            row.querySelector('.rdc-avatar').textContent = name.split(/\s+/).slice(0, 2).map(word => word[0]).join('');
            row.querySelector('strong').textContent = name;
            row.querySelector('small').textContent = subtitle;
            row.querySelector('.rdc-count').textContent = unread || '';
            row.onclick = action;
            list.append(row);
        }

        function updateBadge() {
            const count = [...counts.values()].reduce((total, value) => total + value, 0);
            const badge = find('.rdc-badge');
            badge.hidden = !count;
            badge.textContent = count > 99 ? '99+' : count;
            launcher.setAttribute('aria-label', count ? 'Raven, ' + count + ' unread' : 'Raven');
        }

        async function refresh() {
            const request = ++latestRefresh;
            const [listResult, unread] = await Promise.all([
                api('raven_channel.get_channels', { hide_archived: 1 }),
                api('raven_message.get_unread_count_for_channels'),
            ]);
            if (request !== latestRefresh) return;
            channels = listResult.filter(channel => channel.is_direct_message && !channel.is_archived);
            counts = new Map(unread.filter(row => row.is_direct_message).map(row => [row.name, Number(row.unread_count)]));
            updateBadge();
            if (!active && isPanelOpen()) renderList();
        }

        function queueRefresh() {
            clearTimeout(pendingRefresh);
            pendingRefresh = setTimeout(() => refresh().catch(() => {}), 200);
        }

        async function showPanel() {
            setPanelOpen(true);
            if (active) {
                draft.focus();
                await loadMessages(active.name);
                return;
            }
            search.focus();
            showError('');
            try {
                const [, people] = await Promise.all([refresh(), api('raven_users.get_list')]);
                directory = people;
                if (!active) renderList();
            } catch { showError('Could not load chats. Close and reopen to retry.'); }
        }

        function closePanel(restoreFocus = true) {
            viewRevision++;
            setPanelOpen(false);
            if (restoreFocus) launcher.focus();
        }

        async function startChat(person) {
            if (posting) return;
            const existing = channels.find(channel => channel.peer_user_id === person.name);
            if (existing) {
                openChannel(existing);
                return;
            }
            const revision = viewRevision;
            posting = true;
            showError('Opening conversation...');
            try {
                const id = await api('raven_channel.create_direct_message_channel', { user_id: person.name }, true);
                if (revision === viewRevision) openChannel({ name: id, full_name: person.full_name, peer_user_id: person.name });
                queueRefresh();
            } catch {
                if (revision === viewRevision) showError('Could not start the conversation. Try again.');
            } finally { posting = false; send.disabled = false; }
        }

        function viewChannel(channel, pickCoworker = false) {
            viewRevision++;
            if (choosing !== pickCoworker) search.value = '';
            choosing = pickCoworker;
            active = channel;
            find('h2').textContent = channel ? title(channel) : choosing ? 'New chat' : 'Chats';
            search.placeholder = choosing ? 'Search by name or email' : 'Search conversations or coworkers';
            search.setAttribute('aria-label', search.placeholder);
            search.hidden = list.hidden = Boolean(channel);
            control('new').hidden = Boolean(channel) || choosing;
            control('back').hidden = !channel && !choosing;
            composer.hidden = stream.hidden = !channel;
            if (!channel) renderList();
        }

        function openChannel(channel) {
            clearTimeout(pendingLoad);
            viewChannel(channel);
            stream.replaceChildren();
            draft.value = drafts.get(channel.name) || '';
            showError('Loading messages...');
            if (toast.dataset.channel === channel.name) toast.hidden = true;
            showPanel();
        }

        function renderMessages(messages) {
            const previousScroll = stream.scrollTop;
            const followLatest = stream.scrollHeight - stream.clientHeight - previousScroll <= 24;
            const nextIds = new Set(messages.map(message => message.name));
            const viewportTop = stream.getBoundingClientRect().top;
            let anchor;
            if (!followLatest) {
                for (const item of stream.children) {
                    if (!nextIds.has(item.dataset.messageId)) continue;
                    const bounds = item.getBoundingClientRect();
                    if (bounds.bottom > viewportTop) {
                        anchor = { id: item.dataset.messageId, offset: bounds.top - viewportTop };
                        break;
                    }
                }
            }

            let anchorItem;
            const items = [...messages].reverse().map(message => {
                const item = document.createElement('div');
                item.className = 'rdc-message';
                item.dataset.messageId = message.name;
                if (message.owner === user && !message.is_bot_message) item.classList.add('rdc-mine');
                item.textContent = excerpt(message) || 'Message';
                if (message.name === anchor?.id) anchorItem = item;
                return item;
            });
            stream.replaceChildren(...items);
            if (followLatest) {
                stream.scrollTop = stream.scrollHeight;
            } else {
                stream.scrollTop = previousScroll;
                if (anchorItem) {
                    const newOffset = anchorItem.getBoundingClientRect().top - viewportTop;
                    stream.scrollTop += newOffset - anchor.offset;
                }
            }
        }

        async function loadMessages(id) {
            const request = ++latestLoad;
            try {
                const page = await api('chat_stream.get_messages', { channel_id: id, limit: 40, update_last_visit: 'false' });
                if (request !== latestLoad || active?.name !== id || !visible()) return;
                const messages = page.messages || [];
                renderMessages(messages);
                showError(messages.length ? '' : 'No messages yet.');
                const newest = messages[0]?.creation;
                if (newest && newest > (page.last_visit || '')) {
                    await api('raven_channel_member.track_visit', { channel_id: id, last_visit: newest }, true);
                    queueRefresh();
                }
            } catch {
                if (request === latestLoad && active?.name === id) showError('Could not update the conversation. Reopen it to retry.');
            }
        }

        function queueLoad(id) {
            clearTimeout(pendingLoad);
            pendingLoad = setTimeout(() => {
                if (visible() && active?.name === id) loadMessages(id);
            }, 200);
        }

        composer.onsubmit = async event => {
            event.preventDefault();
            const id = active?.name;
            const text = draft.value.trim();
            if (!id || !text || posting) return;
            posting = send.disabled = true;
            showError('');
            try {
                await api('raven_message.send_message', { channel_id: id, text: '<p>' + escapeHTML(text).replace(/\n/g, '<br>') + '</p>' }, true);
                if (drafts.get(id)?.trim() === text) drafts.delete(id);
                if (active?.name === id) {
                    if (draft.value.trim() === text) draft.value = '';
                    stream.scrollTop = stream.scrollHeight;
                }
                queueLoad(id);
                queueRefresh();
            } catch {
                if (active?.name === id) showError('Could not send the message. Your draft is still here.');
            } finally { posting = send.disabled = false; }
        };

        function notify(event) {
            const id = event.channel_id;
            const channel = channelById(id);
            const sender = channel ? title(channel) : directory.find(person => person.name === event.sent_by)?.full_name || event.sent_by || 'Raven';
            const name = document.createElement('strong');
            name.textContent = sender;
            const preview = document.createElement('small');
            preview.textContent = (excerpt(details(event.last_message_details)) || 'New message').slice(0, 120);
            notice.replaceChildren(name, preview);
            toast.dataset.channel = id;
            toast.hidden = false;
            notice.onclick = () => openChannel(channelById(id) || { name: id, full_name: sender });
            clearTimeout(toastTimer);
            toastTimer = setTimeout(() => { toast.hidden = true; }, 9000);
        }

        bindChatTab(root, launcher, user, () => isPanelOpen() ? closePanel() : showPanel());
        control('back').onclick = () => { latestLoad++; viewChannel(); showError(''); search.focus(); };
        control('new').onclick = () => {
            viewChannel(undefined, true);
            showPanel();
        };
        control('close').onclick = () => closePanel();
        document.addEventListener('click', event => {
            if (isPanelOpen() && !event.composedPath().includes(root)) closePanel(false);
        }, true);
        control('dismiss').onclick = () => { toast.hidden = true; launcher.focus(); };
        panel.addEventListener('keydown', event => {
            if (event.key === 'Escape') { event.stopPropagation(); closePanel(); }
        });
        search.oninput = renderList;
        draft.oninput = () => { if (active) drafts.set(active.name, draft.value); };
        document.addEventListener('visibilitychange', () => {
            if (document.hidden) return;
            queueRefresh();
            if (visible() && active) queueLoad(active.name);
        });
        frappe.realtime.on('raven:unread_channel_count_updated', event => {
            queueRefresh();
            if (!event.channel_id) return;
            if (visible() && active?.name === event.channel_id) {
                if (event.event_type !== 'track_visit') queueLoad(event.channel_id);
            } else if (event.is_dm_channel && event.event_type === 'new_message' && event.sent_by !== user && !channelById(event.channel_id)?.muted) {
                notify(event);
            }
        });
        frappe.realtime.on('connect', () => {
            queueRefresh();
            if (visible() && active) queueLoad(active.name);
        });
        refresh().catch(() => {});
    }

    $(document).on('app_ready', mount);
})();
