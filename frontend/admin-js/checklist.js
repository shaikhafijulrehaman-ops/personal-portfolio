import { apiRequest, showToast } from './api.js?v=3';

export async function loadChecklist() {
    const groups = document.getElementById('check-groups');
    const save = document.getElementById('check-save');
    const total = document.getElementById('check-total');
    save.disabled = true;
    groups.replaceChildren();
    total.textContent = 'Loading…';
    let lists;
    try {
        lists = await Promise.all(['certificates','timeline','projects'].map(table => apiRequest('/api/' + table)));
    } catch {
        total.textContent = 'Unable to load choices. Refresh to retry.';
        return;
    }
    const choices = [];
    const counts = [];
    function update() {
        const checked = choices.filter(c => c.box.checked).length;
        const changed = choices.some(c => c.box.checked !== c.saved);
        total.textContent = checked + ' of ' + choices.length + ' selected' + (changed ? ' · Unsaved' : '');
        save.disabled = !changed;
        for (const {summary, title, boxes} of counts) {
            summary.textContent = title + ' (' + boxes.filter(box => box.checked).length + '/' + boxes.length + ')';
        }
    }
    const [certificates, timeline, projects] = lists;
    const internships = timeline.filter(item => item.badge === 'Internship' || /\binternship\b/i.test(item.title));
    for (const [table,title,items] of [
        ['certificates','Certifications',certificates],
        ['timeline','Internships',internships],
        ['projects','Projects',projects]
    ]) {
        const section = document.createElement('details');
        section.open = true;
        section.innerHTML = '<summary></summary><div class="check-bulk"><button type="button">Select all</button><button type="button">Clear</button></div><div class="check-items"></div>';
        const boxes = [];
        counts.push({summary:section.querySelector('summary'),title,boxes});
        section.querySelectorAll('button').forEach((button,index) => {
            button.onclick = () => {
                for (const box of boxes) box.checked = index === 0;
                update();
            };
        });
        for (const item of items) {
            const label = document.createElement('label');
            label.innerHTML = '<input type="checkbox"><img loading="lazy" alt=""><span><strong></strong><small></small></span>';
            const box = label.querySelector('input');
            box.checked = item.is_visible === true;
            box.onchange = update;
            const img = label.querySelector('img');
            const url = item.image_url || item.logo_url;
            if (url) img.src = optimizeImageUrl(url);
            else img.remove();
            label.querySelector('strong').textContent = item.title || item.name;
            label.querySelector('small').textContent = item.organization || item.company || item.status;
            boxes.push(box);
            choices.push({table,id:item.id,box,saved:box.checked});
            section.querySelector('.check-items').appendChild(label);
        }
        groups.appendChild(section);
    }
    update();
    save.onclick = async () => {
        const changes = choices.filter(c => c.saved !== c.box.checked)
            .map(c => ({table:c.table,id:c.id,visible:c.box.checked}));
        if (!changes.length) return;
        save.disabled = true;
        groups.inert = true;
        save.textContent = 'Saving…';
        try {
            await apiRequest('/api/admin/checklist', {method:'PUT',body:{changes}});
            for (const c of choices) c.saved = c.box.checked;
            showToast('Selection published');
        } catch {
            showToast('Save incomplete. Refresh to check your selection.', 'error');
        } finally {
            groups.inert = false;
            save.textContent = 'Save selection';
            update();
        }
    };
}
