/* Shared line icons. The sprite lives in the document so it also works offline. */
(() => {
  const shapes = {
    home: '<path d="m3 10 9-7 9 7v10a1 1 0 0 1-1 1h-5v-7H9v7H4a1 1 0 0 1-1-1Z"/>',
    box: '<rect x="2" y="4" width="20" height="5" rx="1.5"/><path d="M4 9v10a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1V9m-11 4h6"/>',
    cart: '<path d="M3 9h18l-1.8 10a2 2 0 0 1-2 1.5H6.8a2 2 0 0 1-2-1.5Zm3 0 4-6m8 6-4-6M9 13v4m6-4v4"/>',
    requests: '<rect x="5" y="4.5" width="14" height="17" rx="2"/><rect x="9" y="2" width="6" height="5" rx="1.4" fill="var(--icon-bg, transparent)"/><path d="M9 12h6m-6 4h4"/>',
    help: '<circle cx="12" cy="12" r="9.5"/><path d="M9 9a3 3 0 1 1 4.4 2.6c-1.1.6-1.4 1-1.4 1.9m0 3h.01"/>',
    settings: '<circle cx="12" cy="12" r="3.5"/><path d="m9 4 1-2h4l1 2 2 1 2-.2 2 3.5-1 2v3l1 2-2 3.5-2-.2-2 1-1 2h-4l-1-2-2-1-2 .2-2-3.5 1-2v-3l-1-2 2-3.5 2 .2Z"/>',
    right: '<path d="M4 12h16m-7-7 7 7-7 7"/>',
    back: '<path d="M20 12H4m7 7-7-7 7-7"/>',
    chevron: '<path d="m9 5 7 7-7 7"/>',
    down: '<path d="m5 9 7 7 7-7"/>',
    plus: '<path d="M5 12h14M12 5v14"/>',
    close: '<path d="m6 6 12 12M6 18 18 6"/>',
    refresh: '<path d="M20 5v5h-5M4 19v-5h5M20 10a8.3 8.3 0 0 0-14-3.6M4 14a8.3 8.3 0 0 0 14 3.6"/>',
    history: '<path d="M4 10a8.5 8.5 0 1 1 2 8m-3-8h5M3 10V5m9 3v5l3 2"/>',
    clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
    check: '<path d="m4 12 5 5L20 6"/>',
    done: '<circle cx="12" cy="12" r="9.5"/><path d="m8 12 3 3 5-6"/>',
    return: '<path d="M4 9h10a5 5 0 1 1 0 10h-4M9 4 4 9l5 5"/>',
    id: '<rect x="2" y="5" width="20" height="14" rx="2.5"/><circle cx="8.5" cy="10.5" r="1.8"/><path d="M5.5 15.5a3 3 0 0 1 6 0M15 10h3m-3 4h3"/>',
    dashboard: '<path d="M4 3v17h17M9 15v-4m5 4V5m5 10V8"/>',
    activity: '<path d="M2 12h5l3-8 4 16 3-8h5"/>',
    search: '<circle cx="10.5" cy="10.5" r="7.2"/><path d="m16 16 5 5"/>',
    list: '<path d="M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01"/>',
    grid: '<rect x="3.5" y="3.5" width="6.5" height="6.5" rx="1.5"/><rect x="14" y="3.5" width="6.5" height="6.5" rx="1.5"/><rect x="3.5" y="14" width="6.5" height="6.5" rx="1.5"/><rect x="14" y="14" width="6.5" height="6.5" rx="1.5"/>',
    sort: '<path d="M4 7h9M4 12h7M4 17h5M17 4v16m-4-4 4 4 4-4"/>',
    pin: '<path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 1 1 16 0Z"/><circle cx="12" cy="10" r="2.6"/>',
    trash: '<path d="M3 6h18M9 6V4h6v2M5 6l1 14h12l1-14M10 10v6m4-6v6"/>',
    install: '<path d="M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4"/>',
    user: '<circle cx="12" cy="8" r="4"/><path d="M4 20a8 7 0 0 1 16 0"/>',
    group: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20a6.5 6.5 0 0 1 13 0M16 4.5a3.5 3.5 0 0 1 0 7M18 14q4 1 4 6"/>',
    info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5m0-9h.01"/>',
    warn: '<path d="M10.2 4a2 2 0 0 1 3.6 0l8 14a2 2 0 0 1-1.8 3H4a2 2 0 0 1-1.8-3ZM12 9v4m0 4h.01"/>',
    folder: '<path d="M3 7V5a1 1 0 0 1 1-1h6l2 3h8a1 1 0 0 1 1 1v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Zm0 3h18"/>',
    pen: '<path d="M4 15 16 3a2 2 0 0 1 3 0l2 2a2 2 0 0 1 0 3L9 20l-6 1ZM13 6l5 5M4 15l5 5"/>',
    scissors: '<circle cx="6.5" cy="6.5" r="3.5"/><circle cx="6.5" cy="17.5" r="3.5"/><path d="M9 9l11 11m-5-11 5-5M9 15l3-3"/>',
    tape: '<path d="M18.5 19.5H12a8.5 8.5 0 1 1 7-3H22v3Z"/><circle cx="12" cy="11" r="3.5"/>',
    radio: '<rect x="6" y="7" width="12" height="15" rx="2"/><path d="M15 2v5M9 5v2m1 4h4m-4 4h4m-4 3h4"/>',
    plug: '<path d="M9 3v5m6-5v5M6 8h12v3a6 6 0 0 1-12 0Zm6 9v4"/>',
    paper: '<path d="M6 3h8l5 5v13H6zM14 3v5h5m-10 5h6m-6 4h4"/>',
    clip: '<path d="m7 12 7-7a4 4 0 0 1 6 6l-9 9a5.5 5.5 0 0 1-8-8l9-9m4 5-8 8a1.5 1.5 0 0 1-2-2l7-7"/>',
    speaker: '<rect x="5" y="2" width="14" height="20" rx="2"/><circle cx="12" cy="14" r="4"/><path d="M11 6h2"/>',
    tag: '<path d="M3 4h9l9 9-8 8-10-9Z"/><circle cx="8.3" cy="8.8" r="1.5"/>'
  };
  const sprite = document.createElementNS('http://www.w3.org/2000/svg','svg');
  sprite.setAttribute('aria-hidden','true');
  sprite.setAttribute('width','0');
  sprite.setAttribute('height','0');
  sprite.style.position='absolute';
  sprite.innerHTML=Object.entries(shapes).map(([name,shape]) => '<symbol id="i-'+name+'" viewBox="0 0 24 24">'+shape+'</symbol>').join('');
  document.body.prepend(sprite);
})();
