// Save Image for the dashboards: a button under each one saves what it is showing as a PNG (on a phone or tablet it
// opens the share sheet, which is how a web page can get a picture into Photos)
(function () {
  const LIBRARY = "https://cdn.jsdelivr.net/npm/html-to-image@1.11.13/dist/html-to-image.js";
  const PAGE_WIDTH_SCALE = 2400;   // the saved image is about this wide, so it stays sharp when posted
  const PADDING = 20;

  const button = document.getElementById("dash-save-image");
  if (!button) return;

  const byId = id => document.getElementById(id);
  const chosenText = id => {
    const select = byId(id);
    return select && select.selectedIndex >= 0 && !select.closest("[hidden]") ? select.options[select.selectedIndex].text.trim() : "";
  };

  // "skaters" as the title says it: "Skater"
  const one = kind => (kind || "").replace(/^./, c => c.toUpperCase()).replace(/s$/, "");

  // Each dashboard: the parts that make up the picture (top to bottom), a title, and which settings to name under it
  const PAGES = [
    { marker: "trend-plot", prefix: "trend", file: "season-trends", parts: ["#trend-chips", "#trend-plot"], title: () => `NHL ${one(byId("trend-searchbar").dataset.kind)} Season Trends` },
    // The event map's key goes above the rink, and event_map.js says who and what the map on screen is of
    { marker: "shot-plot", prefix: "shot", file: "event-map", parts: [".shot-results", "#shot-legend", "#shot-plot"], gap: 10,
      title: () => byId("shot-plot").dataset.title || "Event Map", subtitle: () => byId("shot-plot").dataset.subtitle || "" },
    // The scatter is redrawn on its copy by scatter.js, so the saved plot is square
    { marker: "dash-plot", prefix: "dash", file: "scatter-plot", parts: ["#dash-plot"], reshape: copy => window.StatsScatterSquare(copy), title: () => `NHL ${one(byId("dash-plot").dataset.kind)} Scatter Plot`,
      // The lines on the plot (their type is set outside Data Settings), and the minimum to be on it
      first: () => document.querySelector('input[name="line_type"]:checked')?.nextElementSibling.textContent.trim() || "",
      minimum: () => window.StatsScatterMinimum() },
  ];
  const page = PAGES.find(p => byId(p.marker));

  // The situation, position and seasons the chart was drawn with (left off while changed settings are still waiting for Submit)
  function settings() {
    const submit = byId(`${page.prefix}-submit-button`);
    if (submit && submit.getAttribute("aria-disabled") === "false") return "";
    const start = chosenText(`${page.prefix}-season`);
    const end = chosenText(`${page.prefix}-season-end`);
    const seasons = end && end !== start ? `${start} to ${end}` : start;
    return [page.first?.(), chosenText(`${page.prefix}-situation`), chosenText(`${page.prefix}-position`).replace("All Skaters", "All Skater Positions"), page.minimum?.(), seasons]
      .filter(Boolean).join(" · ");
  }

  let loading = null;
  function loadLibrary() {
    if (!loading) {
      loading = new Promise((resolve, reject) => {
        const script = document.createElement("script");
        script.src = LIBRARY;
        script.onload = resolve;
        script.onerror = () => { loading = null; script.remove(); reject(new Error("The image library did not load")); };
        document.head.appendChild(script);
      });
    }
    return loading;
  }

  // Logos, and the initials and numbers over them, are painted onto the picture here rather than by the library, which leaves
  // images out in Safari. They are painted in the order they are on the page, so what covers what stays the same.
  const PAINTED = "img.dash-point, .dash-label, .trend-chip-logo, svg image, .trend-end-label";

  function load(src) {
    return new Promise(resolve => {
      const image = new Image();
      image.onload = () => resolve(image);
      image.onerror = () => resolve(null);
      image.src = src;
    });
  }

  // How see-through an element is, counting what it sits in
  function opacityOf(element, part) {
    let opacity = 1;
    for (let node = element; node && node !== part; node = node.parentElement) opacity *= Number(getComputedStyle(node).opacity);
    return opacity;
  }

  /** What to paint over a part's picture, measured while the page is still as it is. */
  async function overlays(part) {
    const origin = part.getBoundingClientRect();
    const loaded = {};
    const items = [...part.querySelectorAll(PAINTED)].map(element => {
      const box = element.getBoundingClientRect();
      const svg = element.namespaceURI === "http://www.w3.org/2000/svg";
      const source = element.tagName === "IMG" ? (element.hidden ? "" : element.currentSrc || element.src) : element.tagName === "image" ? element.getAttribute("href") : null;
      const style = getComputedStyle(element);
      return { element, source, x: box.left - origin.left, y: box.top - origin.top, width: box.width, height: box.height, opacity: opacityOf(element, part),
        text: source === null ? element.textContent : "", font: `${style.fontWeight} `, size: parseFloat(style.fontSize), family: style.fontFamily,
        color: svg ? style.fill : style.color };
    }).filter(item => item.width && item.height);
    await Promise.all(items.map(async item => {
      if (!item.source) return;
      if (!loaded[item.source]) loaded[item.source] = load(item.source);
      item.image = await loaded[item.source];
    }));
    return items;
  }

  function paint(context, items, zoom, outline) {
    context.save();
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.textAlign = "center";
    context.textBaseline = "middle";
    context.lineJoin = "round";
    items.forEach(item => {
      context.globalAlpha = item.opacity;
      if (item.image) {
        // Fitted inside its box without stretching, as on the page
        const fit = Math.min(item.width / (item.image.naturalWidth || 1), item.height / (item.image.naturalHeight || 1));
        const width = (item.image.naturalWidth || 1) * fit;
        const height = (item.image.naturalHeight || 1) * fit;
        context.drawImage(item.image, (item.x + (item.width - width) / 2) * zoom, (item.y + (item.height - height) / 2) * zoom, width * zoom, height * zoom);
      } else if (item.text) {
        const x = (item.x + item.width / 2) * zoom;
        const y = (item.y + item.height / 2) * zoom;
        context.font = `${item.font}${item.size * zoom}px ${item.family}`;
        context.strokeStyle = outline;
        context.lineWidth = 2.5 * zoom;
        context.strokeText(item.text, x, y);
        context.fillStyle = item.color;
        context.fillText(item.text, x, y);
      }
    });
    context.restore();
  }

  // Hover boxes and the buttons that remove a name are for using the page, not for the picture
  // (the event map's shots are on a canvas, which is painted on separately below)
  const skipped = ["dash-tip", "shot-canvas", "dash-point", "dash-label", "trend-end-label"];
  const keep = node => !(node.classList && skipped.some(name => node.classList.contains(name) && !node.classList.contains("dash-point-text"))) &&
    node.tagName !== "image" && !node.hidden;

  // The picture is taken from a copy of each part, set off the screen, so the page on screen is never changed. The image
  // library does not carry stylesheet rules into SVG drawings, and shows a dropdown's first choice instead of the chosen
  // one, so on the copy the drawing's styles are written onto it and each dropdown is swapped for its chosen text.
  const SVG_STYLES = ["fill", "fill-opacity", "stroke", "stroke-width", "stroke-opacity", "stroke-dasharray", "stroke-linecap",
    "stroke-linejoin", "opacity", "font-family", "font-size", "font-weight", "text-anchor", "dominant-baseline", "paint-order"];

  function copyOf(part) {
    const copy = part.cloneNode(true);
    // Without names, a copied radio button can't take the tick from the one on the page
    copy.querySelectorAll("[name]").forEach(field => field.removeAttribute("name"));
    Object.assign(copy.style, { position: "absolute", left: "-100000px", width: `${part.offsetWidth}px`, boxSizing: "border-box" });
    const chosen = [...part.querySelectorAll("select")].map(select => select.selectedIndex);
    part.after(copy);   // beside the original, so the same stylesheet rules apply to it
    copy.querySelectorAll("select").forEach((select, i) => { select.selectedIndex = chosen[i]; });
    // The axis numbers are much bigger in the picture than on the page (the class sets their size)
    const widest = () => Math.max(0, ...[...copy.querySelectorAll('.dash-tick[text-anchor="end"]')].map(t => t.getComputedTextLength()));
    const narrow = widest();
    copy.classList.add("is-saving");
    if (page.reshape) page.reshape(copy);   // a redrawn chart places everything around the bigger numbers itself
    else {
      // Otherwise the Y title moves out by as much as the numbers beside it grew
      const title = copy.querySelector("select.dash-axis-select");
      if (title) title.style.left = `${Math.max(16, parseFloat(title.style.left) - (widest() - narrow))}px`;
    }
    copy.querySelectorAll('.dash-tick[text-anchor="end"]').forEach(t => t.setAttribute("dy", 2));   // stays level with its grid line
    // Numbers along the bottom that would now run into each other are dropped, keeping the last one
    let edge = Infinity;
    [...copy.querySelectorAll('.dash-tick[text-anchor="middle"]')].reverse().forEach(tick => {
      const half = tick.getComputedTextLength() / 2;
      const x = Number(tick.getAttribute("x"));
      if (x + half + 4 > edge) tick.remove();
      else edge = x - half;
    });

    copy.querySelectorAll("svg, svg *").forEach(node => {
      if (node.closest("defs")) return;
      const computed = getComputedStyle(node);
      const values = SVG_STYLES.map(name => [name, computed.getPropertyValue(name)]);
      // A size written on the drawing itself is carried over as it is
      values.forEach(([name, value]) => { if (value && !(name === "font-size" && node.hasAttribute("font-size"))) node.style.setProperty(name, value); });
    });
    // Each name's remove button is hidden, so its pill closes up around what is left
    // (and the "Show" heading over the event map's key, which only makes sense on the page)
    copy.querySelectorAll(".trend-chip button, :scope > .stats-filter-label").forEach(remove => { remove.style.display = "none"; });
    // Without its remove button a pill ends at the logo, which is drawn past the end of the line: room is added so it stays inside
    copy.querySelectorAll(".trend-chip").forEach(chip => { chip.style.paddingRight = "1.05rem"; });
    // Over the chart the pills are centred in the picture, like the title above them
    if (copy.classList.contains("trend-chips")) copy.style.justifyContent = "center";
    // The pill's logo keeps its place but is left blank here; it is painted on afterwards
    copy.querySelectorAll(".trend-chip-logo").forEach(logo => { logo.style.visibility = "hidden"; });
    copy.querySelectorAll("select").forEach((select, i) => {
      const label = document.createElement("div");
      label.className = select.className;
      label.textContent = chosen[i] >= 0 ? select.options[chosen[i]].text : "";
      // Where the page placed the dropdown, and its size, so the label sits in the same spot
      label.style.cssText = `${select.style.cssText};box-sizing:border-box;width:${select.offsetWidth}px;height:${select.offsetHeight}px;` +
        "border:0;background:none;text-align:center;white-space:nowrap";
      select.after(label);
      select.style.display = "none";
    });
    return copy;
  }

  async function makeImage() {
    await loadLibrary();
    const parts = page.parts.map(selector => document.querySelector(selector)).filter(el => el && !el.hidden && el.offsetWidth && el.offsetHeight);
    if (!parts.length) return null;

    const copies = parts.map(part => ({ part, copy: copyOf(part) }));
    const width = Math.max(...copies.map(({ copy }) => copy.offsetWidth));
    const scale = Math.max(2, Math.min(4, PAGE_WIDTH_SCALE / (width + 2 * PADDING)));
    // The panel carries the site's font (the page body does not), for the titles drawn on the picture
    const style = getComputedStyle(parts[0].closest(".stats-panel") || document.body);
    const background = getComputedStyle(document.documentElement).getPropertyValue("--bg-page").trim() || getComputedStyle(document.body).backgroundColor;
    const color = getComputedStyle(document.documentElement).getPropertyValue("--text-main").trim() || style.color;

    const images = [];
    try {
      for (const { part, copy } of copies) {
        const over = await overlays(copy);
        const image = await window.htmlToImage.toCanvas(copy, { pixelRatio: scale, filter: keep, style: { margin: "0", position: "static" } });
        const zoom = image.width / copy.offsetWidth;
        // The shots are copied straight from the page's canvas: the library can leave a canvas out of the picture (as Safari does)
        part.querySelectorAll("canvas.shot-canvas").forEach(shots => {
          if (!shots.width || !shots.height) return;
          const context = image.getContext("2d");
          context.setTransform(1, 0, 0, 1, 0, 0);
          context.drawImage(shots, shots.offsetLeft * zoom, shots.offsetTop * zoom, shots.offsetWidth * zoom, shots.offsetHeight * zoom);
        });
        paint(image.getContext("2d"), over, zoom, background);
        images.push(image);
      }
    } finally {
      copies.forEach(({ copy }) => copy.remove());
    }

    const subtitle = page.subtitle ? page.subtitle() : settings();
    const header = subtitle ? 62 : 40;
    const footer = 26;   // room for the line along the bottom
    const gap = (page.gap || 0) * scale;   // space under each part but the last
    const canvas = document.createElement("canvas");
    canvas.width = Math.round((width + 2 * PADDING) * scale);
    canvas.height = Math.round(images.reduce((sum, image) => sum + image.height, 0) + gap * (images.length - 1) + (header + footer + 2 * PADDING) * scale);
    const context = canvas.getContext("2d");
    context.fillStyle = background;
    context.fillRect(0, 0, canvas.width, canvas.height);

    context.textAlign = "center";
    context.textBaseline = "top";
    context.fillStyle = color;
    context.font = `bold ${22 * scale}px ${style.fontFamily}`;
    context.fillText(page.title(), canvas.width / 2, PADDING * scale, canvas.width - 2 * PADDING * scale);
    if (subtitle) {
      context.font = `${15 * scale}px ${style.fontFamily}`;
      context.fillText(subtitle, canvas.width / 2, (PADDING + 32) * scale, canvas.width - 2 * PADDING * scale);
    }

    let top = (PADDING + header) * scale;
    for (const image of images) {
      context.drawImage(image, (canvas.width - image.width) / 2, top);
      top += image.height + gap;
    }

    // The site's name in the bottom left corner; where the picture came from and the day it was made in the bottom right
    const date = new Date().toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" });
    context.textAlign = "right";
    context.textBaseline = "bottom";
    context.globalAlpha = 0.7;
    context.font = `${12 * scale}px ${style.fontFamily}`;
    const made = `Image created on analyticswithavery.com on ${date}`;
    const name = "Analytics With Avery";
    // A phone's picture is narrow, so the text is made small enough for the two to keep apart
    const room = canvas.width - 2 * PADDING * scale - 16 * scale;
    const fit = Math.min(1, room / (context.measureText(made).width + context.measureText(name).width));
    context.font = `${12 * scale * fit}px ${style.fontFamily}`;
    const bottom = canvas.height - PADDING * scale * 0.6;
    context.fillText(made, canvas.width - PADDING * scale, bottom);
    context.textAlign = "left";
    context.fillText(name, PADDING * scale, bottom);
    context.globalAlpha = 1;

    const blob = await new Promise(resolve => canvas.toBlob(resolve, "image/png"));
    return new File([blob], `nhl-${page.file}.png`, { type: "image/png" });
  }

  const touch = window.matchMedia("(pointer: coarse)").matches;
  // Loaded ahead of the tap on touch screens, so the share sheet can open while the tap still counts
  if (touch) loadLibrary().catch(() => {});

  function download(file) {
    const link = document.createElement("a");
    link.href = URL.createObjectURL(file);
    link.download = file.name;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  }

  async function deliver(file) {
    if (!(touch && navigator.canShare && navigator.canShare({ files: [file] }))) { download(file); return; }
    try {
      await navigator.share({ files: [file] });
    } catch (error) {
      if (error.name === "AbortError") return;   // the share sheet was closed
      if (error.name !== "NotAllowedError") throw error;
      download(file);   // the phone would no longer open the share sheet for this tap, so the file is saved instead
    }
  }

  // The button stays off while the dashboard is loading: its spinner is up, or a logo on it has not arrived yet.
  // It is switched off (rather than the save waiting) because a phone only opens the share sheet straight after a tap.
  const ready = () => !byId(page.marker).classList.contains("is-loading") && !byId(page.marker).classList.contains("is-empty") &&
    page.parts.every(selector => [...document.querySelectorAll(`${selector} img`)].every(img => img.complete));
  const update = () => { button.disabled = !ready(); };
  if (page) {
    const observer = new MutationObserver(update);
    page.parts.forEach(selector => {
      const part = document.querySelector(selector);
      if (!part) return;
      observer.observe(part, { subtree: true, childList: true, attributes: true, attributeFilter: ["class", "src"] });
      ["load", "error"].forEach(type => part.addEventListener(type, update, true));   // images don't bubble these
    });
    update();
  }

  let busy = false;
  button.addEventListener("click", async () => {
    if (!page || busy || !ready()) return;
    busy = true;
    button.textContent = "Save Image";
    try {
      const file = await makeImage();
      if (file) await deliver(file);
    } catch (error) {
      console.error(error);
      button.textContent = "Could not save, try again";
    } finally {
      busy = false;
    }
  });
})();
