chrome.storage.local.get("base").then(({ base = DEFAULT_BASE }) => {
  const el = document.querySelector(`input[value="${base}"]`);
  if (el) el.checked = true;
});
document.querySelectorAll("input[name=base]").forEach((el) =>
  el.addEventListener("change", async () => {
    await chrome.storage.local.set({ base: el.value });
    document.getElementById("saved").textContent = "Saved. The panel reloads on its own.";
  }));
