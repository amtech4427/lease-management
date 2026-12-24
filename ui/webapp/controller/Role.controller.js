sap.ui.define([
	"lease/ui/base/BaseController",
	"lease/ui/base/api",
	"lease/ui/model/assign",
	"sap/m/MessageBox",
	"sap/m/MessageToast",
	"sap/ui/model/json/JSONModel"
], (BaseController, api, assign, MessageBox, MessageToast, JSONModel) => {
	"use strict";

	const ALL = "*";
	/** Longer lists of chosen entries are not sent along when searching; the check still finds entries that do not fit. */
	const MOST_IDS = 200;

	const KINDS = ["read", "create", "write", "remove", "edit"];

	/** Designing one role: its activities, and the values of each authorization object. */
	return BaseController.extend("lease.ui.controller.Role", {
		onInit() {
			const model = new JSONModel(this.empty());
			model.setSizeLimit(5000);
			this.setModel(model, "list");
			this.getRouter().getRoute("role").attachPatternMatched((event) => this.show(event.getParameter("arguments").id));
		},

		empty: () => ({
			id: null, isNew: false, code: "", name: "", description: "", version: null, canEdit: false, canDelete: false, isFixed: false, busy: false, title: "",
			activities: [], objects: [], holders: [], changes: [], findings: [], isChecked: false, errors: {}
		}),

		async show(id) {
			this._id = id;
			this.watchChanges(null);
			const list = this.getModel("list");
			if (!this.getResource("roles")) { this.getRouter().navTo("home", {}, true); return; }
			assign(list, { ...this.empty(), busy: true, title: this.getText("newRole") });
			try {
				this._parts ??= await api.get("api/roles/parts");
				if (id !== this._id) return;
				if (id === "new") {
					const copy = this._copy;
					this._copy = null;
					this.open({ name: "", description: "", permissions: ["company.read"], objects: Object.fromEntries(this._parts.objects.map((o) => [o, ALL])), holders: [], ...copy, code: "", canEdit: true }, true);
					return;
				}
				const [record, changes] = await Promise.all([api.get(`api/roles/${encodeURIComponent(id)}`), api.get(`api/data/roles/${encodeURIComponent(id)}/changes`)]);
				if (id !== this._id) return;
				this.open(record, false);
				list.setProperty("/changes", changes.items.map((change) => this.describeChange(this.getResource("roles"), this.inWords(change))));
			} catch (error) {
				if (id !== this._id) return;
				this.showError(error);
				this.toList();
			} finally {
				if (id === this._id) list.setProperty("/busy", false);
			}
		},

		open({ permissions, objects, ...role }, isNew) {
			const { permissions: known } = this._parts;
			assign(this.getModel("list"), {
				...role, description: role.description ?? "", id: role.id ?? null, isNew, title: isNew ? this.getText("newRole") : role.name, isFixed: !isNew && !role.canEdit,
				holders: role.holders.map((h) => ({ name: h.name, place: h.companyCode ?? this.getText("allOfRole") })),
				activities: this.rowsOf(known).map(({ area, names }) => ({
					area, names, text: this.getText(`perm_${area}`), about: this.getText(`permText_${area}`),
					...Object.fromEntries(KINDS.map((kind) => [kind, permissions.includes(names[kind])]))
				})),
				objects: this._parts.objects.map((object) => ({ object, text: this.getText(`field_${object}`), tokens: objects[object] === ALL ? [this.all()] : objects[object] })),
				findings: [], isChecked: false, errors: {}
			});
			this._before = this.snapshot();
			this.watchChanges(() => this.snapshot() !== this._before);
		},

		/** One row for each area, with the names of its activities. Amounts in reports are seen, not managed, so they have a row of their own. */
		rowsOf(known) {
			const rows = [];
			for (const name of known) {
				const [area, action] = name === "report.financial" ? ["amounts", "read"] : name.split(".");
				let row = rows.find((r) => r.area === area);
				if (!row) rows.push(row = { area, names: {} });
				row.names[{ delete: "remove", manage: "write" }[action] ?? action] = name;
			}
			return rows;
		},

		all() { return { key: ALL, text: this.getText("allValues") }; },

		/** The history lists activities by their technical names. */
		inWords(change) {
			const { permissions } = change.changes;
			if (!permissions) return change;
			const words = (value) => value && value.split("\n").map((name) => {
				const [area, kind] = name === "report.financial" ? ["amounts", "read"] : name.split(".");
				return `${this.getText(`perm_${area}`)} (${this.getText(`activity_${kind}`)})`;
			}).join(", ");
			return { ...change, changes: { ...change.changes, permissions: { from: words(permissions.from), to: words(permissions.to) } } };
		},

		// ---- What is on the screen ------------------------------------------------------------

		input() {
			const { code, name, description, activities, objects } = this.getModel("list").getData();
			return {
				code, name, description: description || null,
				permissions: activities.flatMap((row) => KINDS.filter((kind) => row[kind] && row.names[kind]).map((kind) => row.names[kind])),
				objects: Object.fromEntries(objects.map(({ object, tokens }) => [object, tokens.some((t) => t.key === ALL) ? ALL : tokens.map((t) => t.key)]))
			};
		},
		snapshot() { return JSON.stringify(this.input()); },
		/** What the check said is about the role as it was then. */
		onChanged() { assign(this.getModel("list"), { findings: [], isChecked: false }); },

		/** Whoever may change something must see it, so the boxes follow each other. */
		onActivity(event) {
			const context = event.getSource().getBindingContext("list");
			const { names, read, create, write, remove } = context.getObject();
			const hasRead = Boolean(names.read);
			const isRead = event.getSource().data("kind") === "read";
			if (hasRead && isRead && !read) for (const kind of KINDS.slice(1)) context.getModel().setProperty(`${context.getPath()}/${kind}`, false);
			if (hasRead && !isRead && (create || write || remove)) context.getModel().setProperty(`${context.getPath()}/read`, true);
			this.onChanged();
		},

		// ---- Values of an object ----------------------------------------------------------------

		async onSuggest(event) {
			const input = event.getSource();
			const { object } = input.getBindingContext("list").getObject();
			const search = event.getParameter("suggestValue") ?? "";
			const query = new URLSearchParams();
			if (search && search !== ALL) query.set("search", search);
			const { objects } = this.input();
			for (const [name, key] of [["company_code", "companyCodes"], ["building", "buildings"]]) {
				const chosen = objects[name];
				if (name !== object && chosen !== ALL && chosen.length && chosen.length <= MOST_IDS) query.set(key, chosen.join(","));
			}
			this._search = (this._search || 0) + 1;
			const request = this._search;
			try {
				const { items } = search === ALL ? { items: [] } : await api.get(`api/roles/values/${object}?${query}`);
				if (request !== this._search) return;
				const chosen = objects[object];
				assign(this.getModel("list"), { choices: [...(chosen === ALL || (search && search !== ALL) ? [] : [this.all()]), ...items.filter(({ key }) => chosen === ALL || !chosen.includes(key))] });
			} catch (error) {
				this.showError(error);
			}
		},

		/** "*" stands alone: choosing it replaces the entries, and choosing an entry replaces it. */
		onTokens(event) {
			event.preventDefault();
			const input = event.getSource();
			const context = input.getBindingContext("list");
			const { type, addedTokens, removedTokens } = event.getParameters();
			const before = context.getProperty("tokens");
			let tokens;
			if (type === "removed") {
				const gone = removedTokens.map((t) => t.getKey());
				tokens = before.filter((t) => !gone.includes(String(t.key)));
			} else {
				const added = addedTokens.map((t) => (t.getKey() === ALL ? this.all() : { key: Number(t.getKey()), text: t.getText() }));
				tokens = added.some((t) => t.key === ALL) ? [this.all()] : [...before.filter((t) => t.key !== ALL && !added.some((a) => a.key === t.key)), ...added];
			}
			context.getModel().setProperty(`${context.getPath()}/tokens`, tokens);
			input.setValue("");
			this.onChanged();
		},
		/** Typing * and Enter is the same as choosing it. */
		onTyped(event) {
			const input = event.getSource();
			if (input.getValue().trim() !== ALL) return;
			const context = input.getBindingContext("list");
			context.getModel().setProperty(`${context.getPath()}/tokens`, [this.all()]);
			input.setValue("");
			this.onChanged();
		},

		// ---- Checking and saving ------------------------------------------------------------------

		showFindings(findings) {
			const { activities, objects } = this.getModel("list").getData();
			const title = ({ part, at }) => (part === "object" ? objects.find((o) => o.object === at) : activities.find((a) => a.area === at))?.text ?? this.getText("activities");
			assign(this.getModel("list"), {
				isChecked: true,
				findings: [...findings].sort((a, b) => a.severity.localeCompare(b.severity)).map((f) => ({ type: f.severity === "error" ? "Error" : "Warning", text: `${title(f)}: ${f.message}` }))
			});
			if (findings.length) this.byId("findings").getDomRef()?.scrollIntoView({ block: "center" });
		},

		async onCheck() {
			const { permissions, objects } = this.input();
			try {
				const { findings } = await api.post("api/roles/check", { id: this.getModel("list").getProperty("/id"), permissions, objects });
				this.showFindings(findings);
			} catch (error) {
				this.showError(error);
			}
		},

		onSave() { return this.save(false); },

		async save(acceptWarnings) {
			const list = this.getModel("list");
			const { id, isNew, version } = list.getData();
			const { code, ...input } = this.input();
			assign(list, { busy: true, errors: {} });
			try {
				const saved = isNew ? await api.post("api/roles", { code, ...input, acceptWarnings }) : await api.patch(`api/roles/${id}`, { ...input, version, acceptWarnings });
				this.watchChanges(null);
				MessageToast.show(this.getText("saved"));
				if (isNew) this.getRouter().navTo("role", { id: saved.id }, true);
				else this.show(this._id);
			} catch (error) {
				if (error.findings) this.showFindings(error.findings);
				if (error.code === "warnings") this.confirmWarnings(error);
				else if (error.code === "invalid" && (error.fields.code || error.fields.name || error.fields.description)) list.setProperty("/errors", error.fields);
				else this.showError(error);
			} finally {
				list.setProperty("/busy", false);
			}
		},

		confirmWarnings(error) {
			const save = this.getText("saveAnyway");
			const lines = this.getModel("list").getProperty("/findings").map(({ text }) => `• ${text}`);
			MessageBox.warning([error.message, "", ...lines].join("\n"), {
				actions: [save, MessageBox.Action.CANCEL], emphasizedAction: save,
				onClose: (action) => { if (action === save) this.save(true); }
			});
		},

		// ---- Other actions --------------------------------------------------------------------------

		onCopy() {
			this.confirmLeave(() => {
				const { permissions, description } = this.input();
				const objects = Object.fromEntries(this.getModel("list").getProperty("/objects").map(({ object, tokens }) => [object, tokens.some((t) => t.key === ALL) ? ALL : tokens]));
				this._copy = { permissions, objects, description };
				this.watchChanges(null);
				this.getRouter().navTo("role", { id: "new" });
			});
		},

		onDelete() {
			const remove = this.getText("delete");
			MessageBox.confirm(this.getText("deleteConfirm"), {
				actions: [remove, MessageBox.Action.CANCEL], emphasizedAction: remove,
				onClose: async (action) => {
					if (action !== remove) return;
					try {
						await api.remove(`api/roles/${this._id}`);
						this.watchChanges(null);
						MessageToast.show(this.getText("deleted"));
						this.toList();
					} catch (error) {
						this.showError(error);
					}
				}
			});
		},

		toList() { this.getRouter().navTo("list", { resource: "roles" }); }
	});
});
