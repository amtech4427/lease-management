sap.ui.define(["sap/ui/core/Control", "sap/ui/core/InvisibleMessage", "lease/ui/model/template"], (Control, InvisibleMessage, template) => {
	"use strict";

	/** An opened field before the cursor, such as `{{partner.na`. */
	const OPEN = /\{\{\s*([\w.]*)$/;
	const WORD = /([\w.]*)$/;

	/**
	 * A text field for document templates. Typing {{ opens a list of the fields that can be used there; Ctrl+Space opens it for the word before
	 * the cursor. Fields and headings are colored by a layer behind the text, which has exactly the same layout as the text itself.
	 */
	return Control.extend("lease.ui.base.TemplateEditor", {
		metadata: {
			properties: {
				value: { type: "string", defaultValue: "" },
				editable: { type: "boolean", defaultValue: true },
				maxLength: { type: "int", defaultValue: 20000 },
				label: { type: "string", defaultValue: "" },
				placeholder: { type: "string", defaultValue: "" },
				hasError: { type: "boolean", defaultValue: false }
			},
			events: { change: { parameters: { value: { type: "string" } } } }
		},

		init() {
			this._fields = [];
			this._matches = [];
		},

		renderer: {
			apiVersion: 2,
			render(rm, control) {
				rm.openStart("div", control).class("leaseEditor").class(control.getHasError() ? "leaseEditorError" : "leaseEditorOk").openEnd();
				rm.openStart("div", `${control.getId()}-scroll`).class("leaseEditorScroll").openEnd();
				rm.openStart("div", `${control.getId()}-marks`).class("leaseEditorMarks").attr("aria-hidden", "true").openEnd().close("div");
				rm.openStart("textarea", `${control.getId()}-text`).class("leaseEditorText").attr("spellcheck", "false").attr("maxlength", control.getMaxLength())
					.attr("aria-label", control.getLabel()).attr("aria-autocomplete", "list").attr("placeholder", control.getPlaceholder());
				if (!control.getEditable()) rm.attr("readonly", "readonly");
				if (control.getHasError()) rm.attr("aria-invalid", "true");
				rm.openEnd().close("textarea");
				rm.close("div");
				rm.openStart("ul", `${control.getId()}-list`).class("leaseSuggestions").attr("role", "listbox").attr("aria-label", control.getLabel()).attr("hidden", "hidden").openEnd().close("ul");
				rm.close("div");
			}
		},

		onAfterRendering() {
			this.text().value = this.getValue();
			this.close();
			this.mark();
		},

		text() { return this.getDomRef("text"); },
		getFocusDomRef() { return this.text(); },

		/** Changes from outside. While someone types, the text is already there. */
		setValue(value) {
			this.setProperty("value", value ?? "", true);
			const text = this.text();
			if (text && text.value !== this.getValue()) {
				text.value = this.getValue();
				this.close();
				this.mark();
			}
			return this;
		},

		/** @param {{ name: string, label: string, isTable: boolean }[]} fields what can be used in this document */
		setFields(fields) {
			this._fields = fields;
			if (this.text()) this.mark();
		},

		// ---- Colors -----------------------------------------------------------------------

		mark() {
			const layer = this.getDomRef("marks");
			const lines = this.text().value.split("\n");
			layer.replaceChildren(...lines.map((line, i) => {
				const row = document.createElement("span");
				if (/^\s*#{1,2}\s/.test(line)) row.className = "leaseMarkHeading";
				for (const { text, isKnown } of template.pieces(line, this._fields)) {
					const piece = document.createElement("span");
					if (isKnown !== undefined) piece.className = isKnown ? "leaseMarkField" : "leaseMarkWrong";
					piece.textContent = text;
					row.append(piece);
				}
				// The mark at the end gives an empty last line its height.
				row.append(i < lines.length - 1 ? "\n" : "\u200b");
				return row;
			}));
		},

		// ---- Typing -----------------------------------------------------------------------

		oninput(event) {
			if (event.target !== this.text()) return;
			this.changed();
			if (OPEN.test(this.before())) this.open(OPEN.exec(this.before())[1]);
			else this.close();
		},

		changed() {
			this.setProperty("value", this.text().value, true);
			this.mark();
			this.fireChange({ value: this.getValue() });
		},

		before() { return this.text().value.slice(0, this.text().selectionStart); },

		onkeydown(event) {
			if (event.key === " " && event.ctrlKey) {
				event.preventDefault();
				this.suggest();
				return;
			}
			if (!this._matches.length) return;
			if (event.key === "ArrowDown") this.choose((this._at + 1) % this._matches.length);
			else if (event.key === "ArrowUp") this.choose((this._at + this._matches.length - 1) % this._matches.length);
			else if (event.key === "Enter" || event.key === "Tab") this.take(this._matches[this._at]);
			else if (event.key === "Escape") this.close();
			else return;
			event.preventDefault();
			event.stopPropagation();
		},
		onmousedown(event) {
			const row = event.target.closest(".leaseSuggestion");
			if (!event.target.closest(".leaseSuggestions")) { this.close(); return; }
			// Keeps the cursor in the text.
			event.preventDefault();
			if (row) this.take(this._matches[Number(row.dataset.at)]);
		},
		onfocusout() { this.close(); },

		// ---- Suggestions ------------------------------------------------------------------

		/** Opens the list for the word before the cursor. Without a match it shows every field. */
		suggest() {
			if (!this.getEditable()) return;
			this.text().focus();
			const word = (OPEN.exec(this.before()) ?? WORD.exec(this.before()))[1];
			this.open(word);
			if (!this._matches.length) this.open("");
		},

		open(term) {
			this._term = term;
			this._matches = this.getEditable() ? template.matching(this._fields, term) : [];
			if (!this._matches.length) { this.close(); return; }
			const list = this.getDomRef("list");
			list.replaceChildren(...this._matches.map(({ name, label }, i) => {
				const row = document.createElement("li");
				row.className = "leaseSuggestion";
				row.id = `${this.getId()}-option-${i}`;
				row.dataset.at = i;
				row.setAttribute("role", "option");
				const [title, code] = [document.createElement("span"), document.createElement("code")];
				title.textContent = label;
				code.textContent = name;
				row.append(title, code);
				return row;
			}));
			list.hidden = false;
			this.text().setAttribute("aria-controls", list.id);
			this.choose(0);
			this.place(list);
			InvisibleMessage.getInstance().announce(`${this._matches.length}`, "Polite");
		},

		/** Puts the list under the cursor, or above it when there is no room below. */
		place(list) {
			const layer = this.getDomRef("marks");
			const walker = document.createTreeWalker(layer, NodeFilter.SHOW_TEXT);
			let left = this.text().selectionStart;
			let node = walker.nextNode();
			while (node && left > node.length) { left -= node.length; node = walker.nextNode(); }
			if (!node) return;
			const range = document.createRange();
			range.setStart(node, left);
			range.collapse(true);
			const cursor = range.getClientRects()[0] ?? node.parentElement.getBoundingClientRect();
			const own = this.getDomRef().getBoundingClientRect();
			const below = cursor.bottom + 4;
			const fits = below + list.offsetHeight <= window.innerHeight || cursor.top - list.offsetHeight < 0;
			list.style.top = `${(fits ? below : cursor.top - list.offsetHeight - 4) - own.top}px`;
			list.style.left = `${Math.max(0, Math.min(cursor.left - own.left, own.width - list.offsetWidth))}px`;
		},

		choose(at) {
			this._at = at;
			[...this.getDomRef("list").children].forEach((row, i) => {
				row.setAttribute("aria-selected", String(i === at));
				if (i === at) row.scrollIntoView({ block: "nearest" });
			});
			this.text().setAttribute("aria-activedescendant", `${this.getId()}-option-${at}`);
		},

		close() {
			this._matches = [];
			const list = this.getDomRef("list");
			if (!list) return;
			list.hidden = true;
			this.text().removeAttribute("aria-activedescendant");
			this.text().removeAttribute("aria-controls");
		},

		/** Replaces what was typed so far with the chosen field. */
		take(field) {
			const text = this.text();
			const opened = OPEN.exec(this.before());
			const start = opened ? opened.index : text.selectionStart - this._term.length;
			// The rest of a field that was being corrected goes too.
			const rest = opened ? /^[\w.]*\s*\}\}/.exec(text.value.slice(text.selectionStart)) : null;
			text.setSelectionRange(start, text.selectionEnd + (rest ? rest[0].length : 0));
			this.insertField(field);
		},

		// ---- Changes from buttons ---------------------------------------------------------

		/** Writes text in place of the selection, so that the browser's undo still works. */
		write(value) {
			const text = this.text();
			text.focus();
			if (!document.execCommand("insertText", false, value)) {
				text.setRangeText(value, text.selectionStart, text.selectionEnd, "end");
				this.changed();
			}
			this.close();
		},

		/** Inserts a field at the cursor. A table gets a line of its own. */
		insertField({ name, isTable }) {
			if (!this.getEditable()) return;
			const { value, selectionStart, selectionEnd } = this.text();
			const field = `{{${name}}}`;
			const [before, after] = [value.slice(0, selectionStart), value.slice(selectionEnd)];
			const opens = isTable && before && !before.endsWith("\n") ? "\n\n" : "";
			const closes = isTable && after && !after.startsWith("\n") ? "\n\n" : "";
			this.write(`${opens}${field}${closes}`);
		},

		/** Makes the line with the cursor a title, a heading, or plain text again. */
		setLine(sign) {
			const text = this.text();
			const cursor = text.selectionStart;
			const start = text.value.lastIndexOf("\n", cursor - 1) + 1;
			const old = /^\s*#{0,2}\s*/.exec(text.value.slice(start).split("\n")[0])[0];
			const now = old.trim() === sign ? "" : `${sign} `;
			text.focus();
			text.setSelectionRange(start, start + old.length);
			if (now) this.write(now);
			else if (old) {
				if (!document.execCommand("delete")) text.setRangeText("");
				this.changed();
			}
			const place = Math.max(start + now.length, cursor + now.length - old.length);
			text.setSelectionRange(place, place);
		},

		replaceAll(from, to) {
			const text = this.text();
			const at = text.value.indexOf(from) + to.length;
			const value = text.value.split(from).join(to);
			text.focus();
			text.setSelectionRange(0, text.value.length);
			this.write(value);
			text.setSelectionRange(at, at);
		}
	});
});
