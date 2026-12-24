sap.ui.define([
	"lease/ui/base/BaseController",
	"lease/ui/base/api",
	"lease/ui/model/assign",
	"lease/ui/model/template",
	"sap/m/MessageBox",
	"sap/m/MessageToast",
	"sap/ui/model/Filter",
	"sap/ui/model/json/JSONModel"
], (BaseController, api, assign, template, MessageBox, MessageToast, Filter, JSONModel) => {
	"use strict";

	const PATH = "api/data/document-templates";
	const WAIT = 400;
	const TABLES = "tables";

	/** Writing a document template: the text with its fields on the left, and the finished document with example data on the right. */
	return BaseController.extend("lease.ui.controller.Template", {
		onInit() {
			this.setModel(new JSONModel(this.empty()), "list");
			this.getModel("list").setSizeLimit(500);
			this.getRouter().getRoute("template").attachPatternMatched((event) => this.show(event.getParameter("arguments").id));
		},

		empty: () => ({
			id: null, isNew: false, code: "", name: "", documentType: "", body: "", version: null, isBlocked: false, canEdit: false, busy: false, title: "", types: [], fields: [], problems: [],
			changes: [], errors: {}, side: "preview"
		}),

		async show(id) {
			this._id = id;
			this.watchChanges(null);
			clearTimeout(this._timer);
			const resource = this.getResource("document-templates");
			if (!resource || (id === "new" && !resource.canCreate)) { this.getRouter().navTo("home", {}, true); return; }
			const list = this.getModel("list");
			assign(list, { ...this.empty(), busy: true, title: this.getText("newTemplate") });
			try {
				this._documents ??= (await api.get("api/templates/fields")).documents;
				if (id !== this._id) return;
				const types = Object.keys(this._documents).map((key) => ({ key, text: this.getText(`enum_documentType_${key}`) }));
				if (id === "new") {
					const copy = this._copy;
					this._copy = null;
					this.open({ code: "", name: "", documentType: "offer_letter", body: "", canEdit: true, ...copy }, types, true);
					return;
				}
				const [record, changes] = await Promise.all([api.get(`${PATH}/${encodeURIComponent(id)}`), api.get(`${PATH}/${encodeURIComponent(id)}/changes`)]);
				if (id !== this._id) return;
				this.open(record, types, false);
				list.setProperty("/changes", changes.items.map((change) => this.describeChange(resource, change)));
			} catch (error) {
				if (id !== this._id) return;
				this.showError(error);
				this.toList();
			} finally {
				if (id === this._id) list.setProperty("/busy", false);
			}
		},

		open({ id = null, code, name, documentType, body, version = null, isBlocked = false, canEdit }, types, isNew) {
			assign(this.getModel("list"), { id, isNew, code, name, documentType, body, version, isBlocked, canEdit, types, errors: {}, title: isNew ? this.getText("newTemplate") : name });
			this.useFields();
			this._before = isNew ? { code: "", name: "", documentType, body: "" } : this.input();
			this.watchChanges(() => Object.keys(this.changed()).length > 0);
			this.preview();
		},

		input() {
			const { code, name, documentType, body } = this.getModel("list").getData();
			return { code: code.trim(), name: name.trim(), documentType, body };
		},
		changed() { return Object.fromEntries(Object.entries(this.input()).filter(([key, value]) => value !== this._before[key])); },

		// ---- Fields -----------------------------------------------------------------------

		/** The fields of the chosen document type, for the suggestions, the list and the check. */
		useFields() {
			const { fields, tables } = this._documents[this.getModel("list").getProperty("/documentType")];
			const entry = (name, group, isTable) => ({ name, label: this.getText(`merge_${name}`), group, groupText: this.getText(`mergeGroup_${group}`), code: `{{${name}}}`, isTable });
			const all = [...fields.map((name) => entry(name, name.split(".")[0], false)), ...tables.map((name) => entry(name, TABLES, true))];
			// The list shows whole groups, also when the server names their fields in several places.
			const groups = [...new Set(all.map((f) => f.group))];
			all.sort((a, b) => groups.indexOf(a.group) - groups.indexOf(b.group));
			this.getModel("list").setProperty("/fields", all);
			this.byId("editor").setFields(all);
			this.byId("search").setValue("");
			this.byId("fields").getBinding("items")?.filter([]);
			this.check();
		},
		groupOf(context) { return { key: context.getProperty("group"), text: context.getProperty("groupText") }; },

		check() {
			const { body, fields } = this.getModel("list").getData();
			this.getModel("list").setProperty("/problems", template.problems(body, fields).map(({ kind, written, suggestion }) => ({
				written, suggestion, text: this.getText(kind === "inline" ? "templateTableInline" : "templateUnknownField", [written]), action: suggestion ? this.getText("templateUse", [suggestion]) : ""
			})));
		},

		onDocumentType() { this.useFields(); this.preview(); },
		onSearch(event) {
			const term = event.getParameter("newValue");
			this.byId("fields").getBinding("items").filter(term ? new Filter({ filters: ["label", "name"].map((path) => new Filter({ path, operator: "Contains", value1: term, caseSensitive: false })), and: false }) : []);
		},
		onField(event) { this.byId("editor").insertField(event.getSource().getBindingContext("list").getObject()); },
		onSuggest() { this.byId("editor").suggest(); },
		onTitleLine() { this.byId("editor").setLine("#"); },
		onHeadingLine() { this.byId("editor").setLine("##"); },
		onUseSuggestion(event) {
			const { written, suggestion } = event.getSource().getBindingContext("list").getObject();
			this.byId("editor").replaceAll(written, suggestion);
		},

		onBody() {
			this.getModel("list").setProperty("/errors/body", "");
			this.check();
			clearTimeout(this._timer);
			this._timer = setTimeout(() => this.preview(), WAIT);
		},

		// ---- Preview ----------------------------------------------------------------------

		async preview() {
			clearTimeout(this._timer);
			const { documentType, body } = this.getModel("list").getData();
			this._request = (this._request || 0) + 1;
			const request = this._request;
			try {
				const { html } = await api.post("api/templates/preview", { documentType, body });
				if (request === this._request) this.showPreview(html);
			} catch (error) {
				if (request === this._request) this.showError(error);
			}
		},

		/** The frame runs no scripts, so whatever a template says is only shown. */
		showPreview(html) {
			const box = this.byId("preview").getDomRef();
			if (!box) { this.byId("preview").addEventDelegate({ onAfterRendering: () => { if (this._html) this.showPreview(this._html); } }); this._html = html; return; }
			this._html = html;
			let frame = box.querySelector("iframe");
			if (!frame) {
				frame = document.createElement("iframe");
				frame.setAttribute("sandbox", "allow-same-origin");
				frame.title = this.getText("preview");
				frame.className = "leasePreview";
				box.append(frame);
			}
			// Typing must not send the reader back to the top.
			const top = frame.contentWindow?.scrollY ?? 0;
			frame.onload = () => frame.contentWindow.scrollTo(0, top);
			frame.srcdoc = html;
		},

		// ---- Saving -----------------------------------------------------------------------

		async onSave() {
			const list = this.getModel("list");
			const { id, isNew, version } = list.getData();
			const body = isNew ? this.input() : this.changed();
			if (!Object.keys(body).length) { MessageToast.show(this.getText("saved")); return; }
			assign(list, { busy: true, errors: {} });
			try {
				const saved = isNew ? await api.post(PATH, body) : await api.patch(`${PATH}/${id}`, { ...body, version });
				this.watchChanges(null);
				MessageToast.show(this.getText("saved"));
				if (isNew) this.getRouter().navTo("template", { id: saved.id }, true);
				else await this.show(this._id);
			} catch (error) {
				const own = ["code", "name", "documentType", "body"].filter((name) => error.fields?.[name]);
				if (own.length) {
					list.setProperty("/errors", error.fields);
					this.byId(own[0] === "body" ? "editor" : own[0]).focus();
				} else this.showError(error);
			} finally {
				list.setProperty("/busy", false);
			}
		},

		onCopy() {
			this.confirmLeave(() => {
				const { documentType, body } = this.input();
				this._copy = { documentType, body };
				this.watchChanges(null);
				this.getRouter().navTo("template", { id: "new" });
			});
		},

		onBlock() {
			const { isBlocked, name } = this.getModel("list").getData();
			const change = () => this.confirmLeave(async () => {
				try {
					await api.patch(`${PATH}/${this._id}`, { isBlocked: !isBlocked, version: this.getModel("list").getProperty("/version") });
					MessageToast.show(this.getText(isBlocked ? "unblocked" : "blocked"));
					this.show(this._id);
				} catch (error) {
					this.showError(error);
				}
			});
			if (isBlocked) { change(); return; }
			const block = this.getText("blockAction");
			MessageBox.confirm(this.getText("blockConfirm", [name]), { actions: [block, MessageBox.Action.CANCEL], emphasizedAction: block, onClose: (action) => { if (action === block) change(); } });
		},

		toList() { this.confirmLeave(() => this.getRouter().navTo("list", { resource: "document-templates" })); },
		onConfiguration() { this.confirmLeave(() => this.toConfiguration()); }
	});
});
