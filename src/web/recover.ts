// Verify and Open panels: gather the encrypted file and shares from dropped files, zips and typed
// words, show progress, then check the shares (Verify) or decrypt and download the contents (Open).
import {
  EMPTY_INPUTS,
  addFiles,
  addProblems,
  addShareText,
  outputName,
  type InputFile,
  type InputState,
  type LoadedKit,
  type Problem,
} from "../core/inputs";
import { LuthenError } from "../core/errors";
import { kitContents, kitSummary, openKit } from "../core/openkit";
import { decodeMnemonic } from "../core/slip39/mnemonic";
import { open, progress, progressLine, verify } from "../core/vault";
import { isVaultKey } from "../core/vaultkey";
import { zipFiles } from "../core/zip";
import {
  LARGE_FILE,
  download,
  droppedFiles,
  el,
  errorText,
  largeFileNote,
  nextPaint,
  pickedFiles,
  type Picked,
} from "./dom";
import { message, say } from "./seal-view";

const problemItem = (p: Problem) => el("li", {}, el("strong", {}, p.name), `: ${p.message}`);

export function mountRecover(root: HTMLElement, mode: "verify" | "open"): void {
  let state: InputState = EMPTY_INPUTS;
  // Problems from the most recent add; older ones stay listed until Clear.
  let latest = 0;
  let typedCount = 0;
  let busy = false;

  const id = `${mode}-files`;
  const picker = el("input", { type: "file", id, multiple: "" });
  const folderPicker = el("input", { type: "file", webkitdirectory: "", multiple: "" });
  folderPicker.hidden = true;
  const folderBtn = el("button", { type: "button" }, "Choose folder");
  const drop = el(
    "div",
    { class: "dropzone" },
    el("label", { for: id }, "Encrypted file and shares"),
    picker,
    el("div", { class: "row" }, folderBtn, folderPicker),
    el(
      "p",
      { class: "hint" },
      "or drop them here: the .age file, share.txt files, holder folders, a vault kit folder, or a zip of any of these.",
    ),
  );

  const typed = el("textarea", {
    id: `${mode}-typed`,
    rows: "4",
    autocomplete: "off",
    spellcheck: "false",
    autocapitalize: "off",
  });
  const addBtn = el("button", { type: "button" }, "Add share");
  const typedBox = el(
    "div",
    { class: "field" },
    el("label", { for: `${mode}-typed` }, el("span", {}, "Or type a share")),
    el("p", { class: "hint" }, "Its words in order, a numbered list, or the word numbers."),
    typed,
    el("div", { class: "row" }, addBtn),
  );

  const cipherInfo = el("p", { class: "loaded" });
  const largeWarn = largeFileNote(mode === "verify" ? "verifying" : "opening");
  const shareList = el("ul", { class: "inputs" });
  const progressInfo = el("p", { class: "progress" });
  const newProblems = el("ul", { class: "problems", "aria-live": "polite" });
  const oldProblems = el("ul", { class: "problems earlier" });
  const oldBox = el("details", {}, el("summary", {}, "Earlier problems"), oldProblems);

  const action = el("button", { type: "button", class: "primary" }, mode === "verify" ? "Verify" : "Open");
  const clearBtn = el("button", { type: "button" }, "Clear");
  const status = message("status");

  root.append(
    drop,
    typedBox,
    el("h2", {}, "Loaded"),
    cipherInfo,
    largeWarn,
    shareList,
    progressInfo,
    newProblems,
    oldBox,
    el("div", { class: "row actions" }, action, clearBtn),
    status,
  );

  function render(): void {
    const { ciphertext, kit } = state;
    cipherInfo.textContent = kit
      ? `Vault kit: ${kit.name} (${kit.files.size} encrypted file${kit.files.size === 1 ? "" : "s"})`
      : ciphertext ? `Encrypted file: ${ciphertext.name}` : "No encrypted file yet";
    const size = kit ? [...kit.files.values()].reduce((sum, b) => sum + b.length, 0) : (ciphertext?.bytes.length ?? 0);
    largeWarn.hidden = size <= LARGE_FILE;
    shareList.replaceChildren(
      ...state.shares.map((s) => {
        const share = decodeMnemonic(s.mnemonic);
        return el("li", {}, `${s.source}: group ${share.groupIndex + 1}, share ${share.memberIndex + 1}`);
      }),
    );
    const p = state.shares.length ? progress(state.shares.map((s) => s.mnemonic)) : undefined;
    say(progressInfo, p && progressLine(p));
    newProblems.replaceChildren(...state.problems.slice(latest).map(problemItem));
    newProblems.hidden = state.problems.length === latest;
    oldProblems.replaceChildren(...state.problems.slice(0, latest).map(problemItem));
    oldBox.hidden = latest === 0;

    drop.classList.toggle("disabled", busy);
    for (const c of [picker, folderPicker, folderBtn, typed, addBtn, clearBtn]) c.disabled = busy;
    const ready = (!!ciphertext || !!kit) && (mode === "verify" ? !!p : !!p?.complete);
    action.disabled = busy || !ready;
  }

  /** Swaps in a new input state; returns whether that step added problems. */
  function apply(next: InputState): boolean {
    latest = state.problems.length;
    state = next;
    say(status, undefined);
    return state.problems.length > latest;
  }

  function fail(e: unknown): void {
    status.classList.add("error");
    say(status, errorText(e));
  }

  /** Reads and adds files; one that cannot be read (e.g. a folder where folder drops are unsupported) becomes a Problem. */
  async function addPicked(pending: Picked[] | Promise<Picked[]>): Promise<void> {
    if (busy) return;
    busy = true;
    render();
    try {
      const picked = await pending;
      if (!picked.length) return;
      const reads = await Promise.allSettled(picked.map((p) => p.read()));
      const files: InputFile[] = [];
      const unread: Problem[] = [];
      reads.forEach((r, i) => {
        const name = picked[i]!.name;
        if (r.status === "fulfilled") files.push({ name, bytes: r.value });
        else unread.push({ name, message: "could not read file" });
      });
      apply(addProblems(addFiles(state, files), unread));
    } catch (e) {
      fail(e);
    } finally {
      busy = false;
      render();
    }
  }

  function addTyped(): void {
    if (busy || !typed.value.trim()) return;
    try {
      typedCount++;
      if (!apply(addShareText(state, typed.value, `Typed share ${typedCount}`))) typed.value = "";
    } catch (e) {
      fail(e);
    }
    render();
  }

  /** Checks a vault kit and, in the Open panel, saves its files as one zip. Returns the status text. */
  async function runKit(kit: LoadedKit, mnemonics: string[]): Promise<string> {
    const lines: string[] = [];
    if (mode === "verify") {
      const result = await verify(kit.keyFile, mnemonics);
      lines.push(`${mnemonics.length} share${mnemonics.length === 1 ? "" : "s"} valid · set ${result.identifier} · ${progressLine(result)}`);
      if (!result.complete) return lines[0]!;
    }
    const parts = { ...kit, readFile: async (id: string) => kit.files.get(id) };
    const opened = await openKit(parts, mnemonics);
    lines.push(kitSummary(opened));
    // Zips here have no ZIP64, so a larger one would be corrupt.
    if (mode === "open" && opened.manifest.files.reduce((sum, f) => sum + f.size, 0) > 0xf0000000) {
      throw new LuthenError("TOO_LARGE", "This vault is too large for the web page (the limit is about 4 GB); use the Luthen command-line tool");
    }
    const good: Record<string, Uint8Array> = {};
    const problems: string[] = opened.indexProblem ? [`${opened.indexProblem}.`] : [];
    let count = 0;
    for await (const f of kitContents(parts, opened)) {
      if ("problem" in f) problems.push(`Could not recover ${f.name}: ${f.problem}`);
      else {
        count++;
        if (mode === "verify") f.bytes.fill(0);
        else good[f.name] = f.bytes;
      }
    }
    if (mode === "verify") lines.push(`${count} of ${opened.manifest.files.length} files can be recovered.`);
    else if (count) {
      const zip = zipFiles(good, new Date());
      try {
        download(zip, "vault-files.zip");
      } finally {
        for (const b of [zip, ...Object.values(good)]) b.fill(0);
      }
      lines.push(`Saved vault-files.zip with ${count} of ${opened.manifest.files.length} files.`);
    }
    if (!opened.manifest.files.length) lines.push("This vault holds no files.");
    if (problems.length) status.classList.add("error");
    if (opened.note !== undefined && mode === "open") lines.push(`Note from the owner: ${opened.note}`);
    return [...lines, ...problems].join("\n");
  }

  async function run(): Promise<void> {
    const { ciphertext, kit, shares } = state;
    if (busy || !(ciphertext || kit) || !shares.length) return;
    const mnemonics = shares.map((s) => s.mnemonic);
    busy = true;
    render();
    status.classList.remove("error");
    say(status, "Working…");
    await nextPaint();
    try {
      if (kit) say(status, await runKit(kit, mnemonics));
      else if (!ciphertext) return;
      else if (mode === "verify") {
        const result = await verify(ciphertext.bytes, mnemonics);
        const n = mnemonics.length;
        const line = `${n} share${n === 1 ? "" : "s"} valid · set ${result.identifier} · ${progressLine(result)}`;
        say(status, result.complete ? `${line}\nunlocks ${ciphertext.name}` : line);
      } else {
        const plaintext = await open(ciphertext.bytes, mnemonics);
        const name = outputName(ciphertext.name);
        try {
          if (isVaultKey(plaintext)) {
            throw new LuthenError("DECRYPT_FAILED", "This is only a vault's key file. To recover the files, clear it and add the whole vault kit");
          }
          download(plaintext, name);
        } finally {
          plaintext.fill(0);
        }
        say(status, `Saved ${name}.`);
      }
    } catch (e) {
      fail(e);
    } finally {
      busy = false;
      render();
    }
  }

  for (const input of [picker, folderPicker]) {
    input.addEventListener("change", async () => {
      const picked = pickedFiles(input.files);
      input.value = "";
      await addPicked(picked);
    });
  }
  folderBtn.addEventListener("click", () => folderPicker.click());
  drop.addEventListener("dragover", (e) => {
    e.preventDefault();
    if (!busy) drop.classList.add("dragging");
  });
  drop.addEventListener("dragleave", () => drop.classList.remove("dragging"));
  drop.addEventListener("drop", (e) => {
    e.preventDefault();
    drop.classList.remove("dragging");
    if (busy) {
      status.classList.remove("error");
      say(status, "Busy — drop again when it finishes.");
      return;
    }
    // Folder contents must be gathered now: the browser empties dataTransfer once this handler returns.
    if (e.dataTransfer) void addPicked(droppedFiles(e.dataTransfer));
  });
  addBtn.addEventListener("click", addTyped);
  clearBtn.addEventListener("click", () => {
    if (busy) return;
    state = EMPTY_INPUTS;
    latest = 0;
    typedCount = 0;
    typed.value = "";
    say(status, undefined);
    render();
  });
  action.addEventListener("click", run);

  render();
}
