(() => {
    const shortcut = 'Alt+R';

    const rpc = async (method, args = {}, write = false) => {
        const url = '/api/method/' + method;
        const response = await fetch(write ? url : url + '?' + new URLSearchParams(args), write ? {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-Frappe-CSRF-Token': frappe.csrf_token },
            body: JSON.stringify(args),
        } : {});
        if (!response.ok) throw new Error(method);
        return (await response.json()).message;
    };

    const api = (method, args, write) => rpc('raven.api.' + method, args, write);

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

    function messageHTML(text, people) {
        const tokens = /(@[^\s]+)|\*\*([^*\n]+)\*\*|\*([^*\n]+)\*|~~([^~\n]+)~~|`([^`\n]+)`|(\n)/g;
        let html = '<p>';
        let cursor = 0;
        for (const token of text.matchAll(tokens)) {
            html += escapeHTML(text.slice(cursor, token.index));
            const [raw, mention, bold, italic, strike, code, newline] = token;
            const person = mention && people.get(mention.slice(1));
            if (person) {
                const label = escapeHTML(person.full_name || person.name);
                html += '<span class="mention" data-type="userMention" data-id="' + escapeHTML(person.name) +
                    '" data-label="' + label + '">@' + label + '</span>';
            } else if (bold) html += '<strong>' + escapeHTML(bold) + '</strong>';
            else if (italic) html += '<em>' + escapeHTML(italic) + '</em>';
            else if (strike) html += '<s>' + escapeHTML(strike) + '</s>';
            else if (code) html += '<code>' + escapeHTML(code) + '</code>';
            else html += newline ? '<br>' : escapeHTML(raw);
            cursor = token.index + raw.length;
        }
        return html + escapeHTML(text.slice(cursor)) + '</p>';
    }

    async function uploadAttachment(file) {
        const body = new FormData();
        body.append('file', file);
        body.append('is_private', '1');
        const response = await fetch('/api/method/upload_file', {
            method: 'POST', headers: { 'X-Frappe-CSRF-Token': frappe.csrf_token }, body,
        });
        if (!response.ok) throw new Error('upload_file');
        const { message } = await response.json();
        return { file_url: message.file_url, file_size: message.file_size };
    }

    function messageBody(html) {
        const template = document.createElement('template');
        template.innerHTML = html;
        const fragment = document.createDocumentFragment();
        const allowed = new Set(['BR', 'P', 'STRONG', 'B', 'EM', 'I', 'S', 'DEL', 'CODE', 'PRE', 'UL', 'OL', 'LI', 'BLOCKQUOTE']);
        function copy(node, parent) {
            if (node.nodeType === Node.TEXT_NODE) {
                parent.append(document.createTextNode(node.textContent));
                return;
            }
            if (node.nodeType !== Node.ELEMENT_NODE || ['SCRIPT', 'STYLE', 'IFRAME', 'OBJECT', 'SVG', 'MATH'].includes(node.tagName)) return;
            const mention = node.tagName === 'SPAN' && node.dataset.type === 'userMention';
            if (allowed.has(node.tagName) || mention) {
                const child = document.createElement(mention ? 'span' : node.tagName.toLowerCase());
                if (mention) child.className = 'rdc-mention';
                parent.append(child);
                parent = child;
            }
            for (const child of node.childNodes) copy(child, parent);
        }
        for (const child of template.content.childNodes) copy(child, fragment);
        return fragment;
    }

    function pollCard(message) {
        const card = document.createElement('details');
        card.className = 'rdc-poll-card';
        const summary = document.createElement('summary');
        summary.textContent = message.content?.split('\n')[0] || 'View poll';
        const body = document.createElement('div');
        card.append(summary, body);
        async function loadPoll() {
            body.textContent = 'Loading poll...';
            try {
                const { poll, current_user_votes: votes } = await api('raven_poll.get_poll', { message_id: message.name });
                const form = document.createElement('form');
                const voted = new Set(votes.map(vote => vote.option));
                for (const option of poll.options) {
                    const label = document.createElement('label');
                    const input = document.createElement('input');
                    input.type = poll.is_multi_choice ? 'checkbox' : 'radio';
                    input.name = 'option';
                    input.value = option.name;
                    input.checked = voted.has(option.name);
                    input.disabled = Boolean(voted.size || poll.is_disabled);
                    label.append(input, document.createTextNode(option.option + ' (' + (option.votes || 0) + ')'));
                    form.append(label);
                }
                if (poll.is_disabled) form.append('Poll closed');
                else {
                    const vote = document.createElement('button');
                    vote.textContent = voted.size ? 'Retract vote' : 'Vote';
                    form.append(vote);
                    const status = document.createElement('span');
                    status.setAttribute('role', 'status');
                    form.append(status);
                    form.onsubmit = async event => {
                        event.preventDefault();
                        const selected = new FormData(form).getAll('option');
                        if (!voted.size && (!selected.length || (poll.max_choices && selected.length > poll.max_choices))) {
                            status.textContent = 'Select an allowed number of options.';
                            return;
                        }
                        vote.disabled = true;
                        try {
                            if (voted.size) await api('raven_poll.retract_vote', { poll_id: poll.name }, true);
                            else await api('raven_poll.add_vote', { message_id: message.name, option_id: selected }, true);
                            await loadPoll();
                        } catch {
                            status.textContent = 'Could not update your vote. Try again.';
                            vote.disabled = false;
                        }
                    };
                }
                body.replaceChildren(form);
            } catch { body.textContent = 'Could not load poll. Close and reopen to retry.'; }
        }
        card.addEventListener('toggle', () => { if (card.open) loadPoll(); });
        return card;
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
                <form class="rdc-composer" hidden>
                    <div class="rdc-staged" data-chat="staged" hidden></div>
                    <div class="rdc-tools-panel" data-chat="tools-panel" hidden></div>
                    <textarea data-chat="draft" aria-label="Message" placeholder="Write a message" rows="2" maxlength="8000"></textarea>
                    <div class="rdc-composer-actions">
                        <div class="rdc-tools" role="group" aria-label="Message tools">
                            <input type="file" data-chat="files" multiple hidden>
                            <button type="button" data-chat="attach" aria-label="Attach files" title="Attach files"><svg viewBox="0 0 24 24"><path d="m8 13 6-6a2 2 0 0 1 3 3l-7 7a4 4 0 0 1-6-6l8-8"/></svg></button>
                            <button type="button" data-chat="format" aria-label="Format message" title="Format message">T</button>
                            <button type="button" data-chat="mention" aria-label="Mention someone" title="Mention someone">@</button>
                            <button type="button" data-chat="emoji" aria-label="Add emoji" title="Add emoji"><svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M8 14a4 4 0 0 0 8 0M9 9h.01M15 9h.01"/></svg></button>
                            <button type="button" data-chat="poll" aria-label="Create poll" title="Create poll"><svg viewBox="0 0 24 24"><path d="M5 5v14h14M9 15v-3m4 3V7m4 8v-5"/></svg></button>
                            <button type="button" data-chat="document" aria-label="Link an ERP record" title="Link an ERP record"><svg viewBox="0 0 24 24"><path d="M6 21h12V8l-5-5H6zM13 3v5h5M9 13h6m-6 4h6"/></svg></button>
                        </div>
                        <button type="submit" class="rdc-send">Send</button>
                    </div>
                </form>
            </section>
            <button class="rdc-launcher" type="button" aria-label="Raven" title="Open Raven (${shortcut}) or drag to move" aria-keyshortcuts="${shortcut}" aria-expanded="false" aria-controls="raven-desk-chat-panel">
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
        const send = composer.querySelector('.rdc-send');
        const list = find('.rdc-list');
        const stream = find('.rdc-messages');
        const status = find('.rdc-status');
        const toast = find('.rdc-toast');
        const notice = control('notice');
        const drafts = new Map();
        const toolsPanel = control('tools-panel');
        const filesInput = control('files');
        let openTool;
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
            } finally { posting = false; }
        }

        function viewChannel(channel, pickCoworker = false) {
            viewRevision++;
            if (choosing !== pickCoworker) search.value = '';
            choosing = pickCoworker;
            active = channel;
            showTool();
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
            draft.value = getDraft(channel.name).text;
            renderStaged();
            showError('Loading messages...');
            if (toast.dataset.channel === channel.name) toast.hidden = true;
            showPanel();
        }

        function getDraft(id) {
            if (!drafts.has(id)) drafts.set(id, { text: '', files: [], record: null, key: undefined });
            return drafts.get(id);
        }

        function toolButton(text, action) {
            const button = document.createElement('button');
            button.type = 'button';
            button.textContent = text;
            button.onclick = action;
            return button;
        }

        function renderStaged() {
            const staged = control('staged');
            staged.replaceChildren();
            if (active) {
                const state = getDraft(active.name);
                const stageChip = (label, remove) => {
                    const chip = toolButton(label + ' \u00d7', () => {
                        remove();
                        state.key = undefined;
                        renderStaged();
                    });
                    chip.setAttribute('aria-label', 'Remove ' + label);
                    staged.append(chip);
                };
                for (const entry of state.files) {
                    stageChip(entry.file.name, () => { state.files = state.files.filter(file => file !== entry); });
                }
                if (state.record) stageChip(state.record.link_document, () => { state.record = null; });
            }
            staged.hidden = !staged.childElementCount;
        }

        function showTool(name, render) {
            if (openTool) control(openTool).setAttribute('aria-expanded', 'false');
            openTool = openTool === name ? undefined : name;
            toolsPanel.replaceChildren();
            toolsPanel.hidden = !openTool;
            if (!openTool) return;
            control(openTool).setAttribute('aria-expanded', 'true');
            render();
        }

        function insertDraft(value, suffix = '', useSelection = false) {
            const start = draft.selectionStart;
            const end = draft.selectionEnd;
            const selected = useSelection ? draft.value.slice(start, end) : '';
            const insertion = value + selected + suffix;
            if (draft.value.length - (end - start) + insertion.length > draft.maxLength) {
                showError('The message is too long.');
                return;
            }
            draft.setRangeText(insertion, start, end, 'end');
            draft.oninput();
            showTool();
            draft.focus();
            if (useSelection) draft.setSelectionRange(start + value.length, start + value.length + selected.length);
        }

        control('attach').onclick = () => filesInput.click();
        filesInput.onchange = () => {
            if (active) {
                const state = getDraft(active.name);
                state.files.push(...Array.from(filesInput.files, file => ({ file })));
                state.key = undefined;
                showTool();
                renderStaged();
                draft.focus();
            }
            filesInput.value = '';
        };
        control('format').onclick = () => showTool('format', () => {
            for (const [label, marker] of [['Bold', '**'], ['Italic', '*'], ['Strike', '~~'], ['Code', String.fromCharCode(96)]]) {
                toolsPanel.append(toolButton(label, () => insertDraft(marker, marker, true)));
            }
        });
        control('emoji').onclick = () => showTool('emoji', () => {
            for (const code of [0x1f604, 0x1f602, 0x1f642, 0x1f914, 0x1f44d, 0x1f44f, 0x1f389, 0x1f64f, 0x2764, 0x2705]) {
                const emoji = String.fromCodePoint(code);
                toolsPanel.append(toolButton(emoji, () => insertDraft(emoji)));
            }
        });
        control('mention').onclick = () => showTool('mention', async () => {
            const revision = viewRevision;
            const field = document.createElement('input');
            field.type = 'search';
            field.placeholder = 'Search Raven users';
            field.setAttribute('aria-label', 'Search Raven users');
            const matches = document.createElement('div');
            matches.className = 'rdc-mention-results';
            toolsPanel.append(field, matches);
            field.focus();
            function filter() {
                const query = field.value.trim().toLowerCase();
                const people = directory.filter(person => person.enabled && person.name !== user &&
                    [person.full_name, person.name].some(value => value?.toLowerCase().includes(query)));
                matches.replaceChildren(...people.slice(0, 12).map(person =>
                    toolButton(person.full_name || person.name, () => insertDraft('@' + person.name + ' '))));
                if (!matches.childElementCount) matches.textContent = 'No matching Raven users.';
            }
            field.oninput = filter;
            if (!directory.length) {
                matches.textContent = 'Loading Raven users...';
                try { directory = await api('raven_users.get_list'); }
                catch { matches.textContent = 'Could not load Raven users.'; return; }
            }
            if (revision === viewRevision && openTool === 'mention') filter();
        });

        control('document').onclick = () => showTool('document', () => {
            const revision = viewRevision;
            const typeHost = document.createElement('div');
            const recordHost = document.createElement('div');
            const feedback = document.createElement('small');
            feedback.setAttribute('role', 'status');
            let recordControl;
            function chooseType(doctype) {
                recordHost.replaceChildren();
                recordControl = doctype ? frappe.ui.form.make_control({
                    parent: recordHost,
                    df: { fieldtype: 'Link', fieldname: 'raven_record', label: 'Record', options: doctype },
                    render_input: true,
                }) : undefined;
            }
            const attach = toolButton('Link record', async () => {
                const doctype = typeControl.get_value();
                const docname = recordControl?.get_value();
                if (!doctype || !docname) { feedback.textContent = 'Choose a document type and record.'; return; }
                attach.disabled = true;
                try {
                    const record = await rpc('frappe.client.get_value', { doctype, fieldname: 'name', filters: docname });
                    if (record?.name !== docname) throw new Error('Record unavailable');
                    if (revision !== viewRevision || openTool !== 'document' || !toolsPanel.contains(attach)) return;
                    const state = getDraft(active.name);
                    state.record = { link_doctype: doctype, link_document: docname };
                    state.key = undefined;
                    showTool();
                    renderStaged();
                    draft.focus();
                } catch { feedback.textContent = 'Could not read this record. Check your access and try again.'; }
                finally { attach.disabled = false; }
            });
            toolsPanel.append(typeHost, recordHost, attach, feedback);
            const typeControl = frappe.ui.form.make_control({
                parent: typeHost,
                df: {
                    fieldtype: 'Link', fieldname: 'raven_doctype', label: 'Document type', options: 'DocType',
                    change() { chooseType(this.get_value()); },
                },
                render_input: true,
            });
            typeControl.get_query = () => ({ filters: { issingle: 0, istable: 0 } });
            typeControl.$input.trigger('focus');
        });

        control('poll').onclick = () => showTool('poll', () => {
            const revision = viewRevision;
            const id = active.name;
            const question = document.createElement('input');
            question.placeholder = 'Poll question';
            question.setAttribute('aria-label', 'Poll question');
            const choices = document.createElement('textarea');
            choices.rows = 3;
            choices.placeholder = 'Enter one option per line';
            choices.setAttribute('aria-label', 'Poll options, one per line');
            const feedback = document.createElement('small');
            feedback.setAttribute('role', 'status');
            function checkbox(label) {
                const wrapper = document.createElement('label');
                const input = document.createElement('input');
                input.type = 'checkbox';
                wrapper.append(input, document.createTextNode(label));
                toolsPanel.append(wrapper);
                return input;
            }
            toolsPanel.append(question, choices);
            const multiple = checkbox(' Allow multiple choices');
            const anonymous = checkbox(' Anonymous voting');
            const create = toolButton('Post poll', async () => {
                if (posting) return;
                const title = question.value.trim();
                const options = [...new Set(choices.value.split('\n').map(option => option.trim()).filter(Boolean))];
                if (!title || options.length < 2) { feedback.textContent = 'Enter a question and at least two different options.'; return; }
                posting = create.disabled = true;
                try {
                    await api('raven_poll.create_poll', {
                        channel_id: id, question: title, options: options.map(option => ({ option })),
                        is_multi_choice: multiple.checked, is_anonymous: anonymous.checked,
                    }, true);
                    if (revision === viewRevision && openTool === 'poll' && toolsPanel.contains(create)) {
                        showTool();
                        draft.focus();
                    }
                    queueLoad(id);
                    queueRefresh();
                } catch { feedback.textContent = 'Could not post the poll. Try again.'; }
                finally { posting = create.disabled = false; }
            });
            toolsPanel.append(create, feedback);
            question.focus();
        });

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

            const previousPolls = new Map();
            for (const item of stream.children) {
                const poll = item.querySelector('.rdc-poll-card');
                if (poll) previousPolls.set(item.dataset.messageId, poll);
            }
            let anchorItem;
            const items = [...messages].reverse().map(message => {
                const item = document.createElement('div');
                item.className = 'rdc-message';
                item.dataset.messageId = message.name;
                if (message.owner === user && !message.is_bot_message) item.classList.add('rdc-mine');
                if (message.poll_id) {
                    item.append(previousPolls.get(message.name) || pollCard(message));
                } else {
                    if (message.text) item.append(messageBody(message.text));
                    if (message.file) {
                        const file = new URL(message.file, window.location.href);
                        if (file.origin === window.location.origin && /^\/(?:private\/)?files\//.test(file.pathname)) {
                            const attachment = document.createElement('a');
                            attachment.href = file.href;
                            attachment.textContent = excerpt(message) || 'Open attachment';
                            attachment.target = '_blank';
                            attachment.rel = 'noopener noreferrer';
                            item.append(attachment);
                        }
                    }
                    if (message.link_doctype && message.link_document) {
                        const record = document.createElement('a');
                        record.href = frappe.utils.get_form_link(message.link_doctype, message.link_document);
                        record.textContent = message.link_doctype + ': ' + message.link_document;
                        record.target = '_blank';
                        record.rel = 'noopener noreferrer';
                        item.append(record);
                    }
                    if (!item.childNodes.length) item.textContent = excerpt(message) || 'Message';
                }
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
            if (!id || posting) return;
            const state = getDraft(id);
            const text = state.text.trim();
            if (!text && !state.files.length && !state.record) return;
            posting = send.disabled = composer.inert = true;
            state.key ||= Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('');
            showError(state.files.length ? 'Sending attachments...' : '');
            try {
                for (const entry of state.files) entry.uploaded ||= await uploadAttachment(entry.file);
                const users = new Map(directory.filter(person => person.enabled).map(person => [person.name, person]));
                await api('raven_message.send_message_with_attachments', {
                    channel_id: id, content: text ? messageHTML(text, users) : '', files: state.files.map(entry => entry.uploaded),
                    client_id: state.key, ...state.record,
                }, true);
                drafts.delete(id);
                if (active?.name === id) {
                    draft.value = '';
                    showTool();
                    renderStaged();
                    stream.scrollTop = stream.scrollHeight;
                    showError('');
                }
                queueLoad(id);
                queueRefresh();
            } catch {
                if (active?.name === id) showError('Could not send the message. Your draft is still here.');
            } finally {
                posting = send.disabled = composer.inert = false;
            }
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

        const togglePanel = () => isPanelOpen() ? closePanel() : showPanel();
        bindChatTab(root, launcher, user, togglePanel);
        frappe.ui.keys.add_shortcut({
            shortcut: shortcut.toLowerCase(),
            description: 'Open or close Floating Raven',
            ignore_inputs: true,
            action(event) {
                const keyEvent = event.originalEvent || event;
                if (event.isDefaultPrevented() || keyEvent.repeat || keyEvent.isComposing) return false;
                togglePanel();
            },
        });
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
        draft.oninput = () => {
            if (!active) return;
            const state = getDraft(active.name);
            state.text = draft.value;
            state.key = undefined;
        };
        toolsPanel.onkeydown = event => {
            if (event.key === 'Enter' && event.target.matches('input:not([type=checkbox])')) event.preventDefault();
        };
        draft.onkeydown = event => {
            if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
                event.preventDefault();
                composer.requestSubmit();
            }
        };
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
