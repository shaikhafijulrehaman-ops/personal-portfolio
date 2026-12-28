// Keep the full grids intact so expanding preserves their search and filters.
function setupShowcase(sectionId, selector) {
    const section = document.getElementById(sectionId);
    if (section.hidden) return;
    const originals = Array.from(section.querySelectorAll(selector));
    if (!originals.length) return;
    const heading = section.querySelector('h2');
    const controls = document.createElement('div');
    controls.className = 'showcase-controls';
    controls.innerHTML = '<button type="button" class="motion-toggle">Pause</button><button type="button" class="view-toggle" aria-expanded="false">View All</button>';
    const toggle = controls.querySelector('.view-toggle');
    const motion = controls.querySelector('.motion-toggle');
    const full = document.createElement('div');
    full.id = sectionId + '-full';
    full.hidden = true;
    toggle.setAttribute('aria-controls', full.id);
    const rail = document.createElement('div');
    rail.className = 'showcase-rail';
    rail.setAttribute('role', 'region');
    rail.setAttribute('aria-label', heading.textContent + ' preview');
    const preview = originals.map(card => {
        const copy = card.cloneNode(true);
        copy.removeAttribute('data-aos');
        copy.removeAttribute('data-tilt');
        copy.removeAttribute('style');
        copy.querySelectorAll('.js-tilt-glare').forEach(el => el.remove());
        if (card.matches('.cert-card')) copy.onclick = () => card.querySelector('button').click();
        const proof = copy.querySelector('.intern-proof');
        if (proof) proof.onclick = () => card.querySelector('.intern-proof').click();
        return copy;
    });
    while (heading.nextSibling) full.appendChild(heading.nextSibling);
    rail.append(...preview);
    section.append(controls, rail, full);
    section.classList.add('showcase');
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
    let paused = reduced.matches, hover = false, touching = false, visible = false;
    let frame = 0, last = 0, remainder = 0;
    function step(now) {
        const distance = Math.min(now - (last || now), 60) * 0.036 + remainder;
        last = now;
        remainder = distance % 1;
        const first = rail.firstElementChild;
        const stride = rail.children[1].offsetLeft - first.offsetLeft;
        let offset = rail.scrollLeft + Math.floor(distance);
        if (offset >= stride) {
            rail.append(first);
            offset -= stride;
        }
        rail.scrollLeft = offset;
        frame = requestAnimationFrame(step);
    }
    function sync() {
        cancelAnimationFrame(frame);
        last = 0;
        const canMove = !rail.hidden && rail.scrollWidth > rail.clientWidth + 1 && preview.length > 1;
        motion.hidden = !canMove;
        motion.textContent = paused ? 'Play' : 'Pause';
        if (canMove && visible && !paused && !hover && !touching && !rail.matches(':focus-within') &&
            !document.body.classList.contains('viewing-certificate')) {
            frame = requestAnimationFrame(step);
        }
    }
    toggle.onclick = () => {
        const expand = full.hidden;
        rail.hidden = expand;
        full.hidden = !expand;
        toggle.textContent = expand ? 'Show Less' : 'View All';
        toggle.setAttribute('aria-expanded', String(expand));
        sync();
        window.AOS?.refreshHard();
    };
    motion.onclick = () => { paused = !paused; sync(); };
    rail.addEventListener('pointerenter', e => { hover = e.pointerType === 'mouse'; sync(); });
    rail.addEventListener('pointerleave', () => { hover = false; sync(); });
    rail.addEventListener('touchstart', () => { touching = true; sync(); }, { passive: true });
    for (const event of ['touchend','touchcancel']) rail.addEventListener(event, () => {
        touching = false;
        sync();
    }, { passive: true });
    rail.addEventListener('focusin', sync);
    rail.addEventListener('focusout', () => queueMicrotask(sync));
    reduced.addEventListener('change', () => { paused = reduced.matches; sync(); });
    new ResizeObserver(sync).observe(rail);
    new IntersectionObserver(([entry]) => { visible = entry.isIntersecting; sync(); }).observe(rail);
    sync();
}
