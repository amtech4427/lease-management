sap.ui.define([
	"lease/ui/base/ReportPage",
	"lease/ui/base/api",
	"lease/ui/base/reportFilter",
	"lease/ui/model/assign",
	"lease/ui/model/report",
	"sap/m/ActionSheet",
	"sap/m/Button",
	"sap/m/CheckBox",
	"sap/m/Dialog",
	"sap/m/HBox",
	"sap/m/Input",
	"sap/m/Label",
	"sap/m/MessageBox",
	"sap/m/MessageToast",
	"sap/m/ResponsivePopover",
	"sap/m/Select",
	"sap/m/Text",
	"sap/m/TextArea",
	"sap/m/VBox",
	"sap/ui/core/Item",
	"sap/ui/model/Filter"
], (
	ReportPage, api, reportFilter, assign, report, ActionSheet, Button, CheckBox, Dialog, HBox, Input, Label, MessageBox, MessageToast, ResponsivePopover, Select, Text, TextArea, VBox, Item, Filter
) => {
	"use strict";

	const ZONES = ["rows", "across", "values", "filters"];
	/** As many as the server takes; see reports/definition.js. */
	const MOST = { rows: 8, across: 1, values: 8, filters: 10 };
	/** The grain a date starts with. Days are rarely what a report is about. */
	const GRAINS = ["month", "quarter", "year", "day"];
	const WAIT = 350;

	const without = (list, at) => list.filter((_, i) => i !== at);
	const inserted = (list, at, item) => [...list.slice(0, at), item, ...list.slice(at)];

	/**
	 * Puts a report together. Fields are dragged from the list on the left into four areas.
	 * Selecting a field does the same from a menu, for the keyboard and for touch screens.
	 */
	return ReportPage.extend("lease.ui.controller.ReportBuilder", {
		onInit() {
			this.startPage("reportBuilder", this.empty());
			this.getModel("list").setSizeLimit(1000);
		},

		empty: () => ({
			id: null, canEdit: true, name: "", description: "", isShared: false, version: null, source: "", sources: [], saved: [], palette: [],
			rows: [], across: [], values: [], filters: [], subtotals: false, hasResult: false, content: null, heading: ""
		}),

		async show({ id }) {
			if (!this.canBuildReports()) { this.getRouter().navTo("home", {}, true); return; }
			// After the first save the address changes, but the page already shows this report.
			if (this._savedId === id) { this._savedId = null; return; }
			this._id = id;
			this.watchChanges(null);
			this.closeSettings();
			this.showNothing();
			const list = this.getModel("list");
			assign(list, { ...this.empty(), heading: this.getText("newReport"), busy: true });
			try {
				const meta = await this.loadMeta();
				const [record, saved] = await Promise.all([
					id === "new" ? null : api.get(`api/reports/${encodeURIComponent(id)}`),
					id === "new" ? api.get("api/data/reports?top=100") : { items: [] }
				]);
				if (id !== this._id) return;
				assign(list, {
					sources: Object.entries(meta.sources).map(([key, { icon }]) => ({ key, icon: `sap-icon://${icon}`, title: this.getText(`source_${key}`), text: this.getText(`sourceText_${key}`) })),
					saved: saved.items.map((r) => ({ ...r, sourceText: this.getText(`source_${r.reportSource}`) }))
				});
				if (record) {
					const { source, rows, across, values, filters } = record.definition;
					const fields = [...rows, ...(across ? [across] : []), ...values, ...filters].map((f) => f.field);
					if (fields.some((name) => name !== "records" && !meta.sources[source].fields[name])) throw new Error(this.getText("reportNeedsAmounts"));
					if (await this.companiesOfReport(!this.chosenCompanies())) this.open(record);
				}
			} catch (error) {
				if (id !== this._id) return;
				this.showError(error);
				this.toReports();
			} finally {
				if (id === this._id) list.setProperty("/busy", false);
			}
		},

		/** Shows a saved report in the areas. */
		open({ id, name, description, isShared, version, definition, canEdit, isOwn }) {
			const { source, rows, across, values, filters, subtotals, sort } = definition;
			this.usePalette(source);
			assign(this.getModel("list"), {
				id, name, description: description ?? "", isShared: isShared && (canEdit || isOwn), version, canEdit, heading: name, rows, across: across ? [across] : [], filters, subtotals,
				values: values.map((v, i) => ({ ...v, sort: sort?.value === i ? (sort.descending ? "desc" : "asc") : "none" }))
			});
			this.remember();
			this.load();
		},

		// ---- What the report is about -----------------------------------------------------

		async onSource(event) {
			this.usePalette(event.getSource().getBindingContext("list").getProperty("key"));
			this.remember();
			// The company codes come before the first figures.
			if (await this.companiesOfReport(true)) this.load();
		},
		/** Asks which company codes the figures are for. Someone who closes the window stays here and sees all. Returns whether the page is still open. */
		async companiesOfReport(asks) {
			if (!asks || !this.hasSeveralCompanies()) return true;
			const answer = await this.askCompanies();
			if (answer === null && !this.chosenCompanies()) this.keepCompanies("all");
			return answer !== undefined;
		},
		onOpenSaved(event) { this.getRouter().navTo("reportBuilder", { id: event.getSource().getBindingContext("list").getProperty("id") }); },

		usePalette(source) {
			const kind = (type) => (type === "date" ? "2" : report.NUMBERS.includes(type) ? "3" : "1");
			const palette = Object.entries(this._meta.sources[source].fields).filter(([, { erp }]) => !erp || this.getSession().getProperty("/hasErp")).map(([field, { type }]) => ({ field, type, kind: kind(type), text: this.fieldText(field) }));
			palette.push({ field: "records", type: "count", kind: "3", text: this.fieldText("records") });
			palette.sort((a, b) => a.kind.localeCompare(b.kind) || a.text.localeCompare(b.text));
			assign(this.getModel("list"), { source, palette });
			this.byId("search").setValue("");
			this.byId("palette").getBinding("items")?.filter([]);
		},

		onStartOver() {
			const again = () => {
				if (this._id !== "new") { this.watchChanges(null); this.getRouter().navTo("reportBuilder", { id: "new" }); return; }
				this.show({ id: "new" });
			};
			if (!ZONES.some((zone) => this.zone(zone).length)) { again(); return; }
			const action = this.getText("startOver");
			MessageBox.confirm(this.getText("changeSourceConfirm"), { actions: [action, MessageBox.Action.CANCEL], emphasizedAction: action, onClose: (chosen) => { if (chosen === action) again(); } });
		},

		onSearchFields(event) {
			const term = event.getParameter("newValue");
			this.byId("palette").getBinding("items").filter(term ? [new Filter("text", "Contains", term)] : []);
		},
		kindGroup(context) {
			const kind = context.getProperty("kind");
			return { key: kind, text: this.getText({ 1: "kindGroups", 2: "kindDates", 3: "kindNumbers" }[kind]) };
		},
		kindIcon: (type) => `sap-icon://${{ date: "calendar", money: "money-bills", area: "measure", int: "number-sign", count: "number-sign", enum: "tags", bool: "tags" }[type] ?? "text"}`,

		// ---- The four areas ---------------------------------------------------------------

		zone(name) { return this.getModel("list").getProperty(`/${name}`) ?? []; },
		typeOf(name) { return name === "records" ? "count" : this._meta.sources[this.getModel("list").getProperty("/source")].fields[name].type; },

		/** The areas a field can go into. */
		zonesFor(name) {
			const type = this.typeOf(name);
			if (type === "count") return ["values"];
			return report.NUMBERS.includes(type) ? ["values", "filters"] : ZONES;
		},

		/** A field with the settings it starts with in an area, or null when it is there already. */
		newItem(zone, name, others) {
			const type = this.typeOf(name);
			const free = (choices, key) => choices.find((choice) => !others.some((o) => o.field === name && o[key] === choice));
			if (zone === "filters") return others.some((o) => o.field === name) ? null : reportFilter.empty(name, type);
			if (zone === "values") {
				const fn = free(type === "count" ? ["count"] : this._meta.functions[type], "fn");
				return fn ? { field: name, fn, sort: "none" } : null;
			}
			// Rows and columns together must not repeat a field.
			const placed = [...others, ...(zone === "rows" ? this.zone("across") : this.zone("rows"))];
			if (type !== "date") return placed.some((o) => o.field === name) ? null : { field: name };
			const grain = GRAINS.find((g) => !placed.some((o) => o.field === name && o.grain === g));
			return grain ? { field: name, grain } : null;
		},

		/**
		 * Puts a field into an area, or moves it there.
		 * @param {object} what the field's name, and where it was: `from` (area) and `index`; without them it comes from the list
		 */
		place({ field, from, index }, zone, at = Infinity) {
			const list = this.getModel("list");
			if (!this.zonesFor(field).includes(zone)) { MessageToast.show(this.getText("notInZone", [this.fieldText(field)])); return; }
			const items = this.zone(zone);
			if (from === zone) {
				const rest = without(items, index);
				this.change({ [zone]: inserted(rest, at > index ? at - 1 : at, items[index]) });
				return;
			}
			if (from) list.setProperty(`/${from}`, without(this.zone(from), index));
			// The column area holds one field, so a new one takes its place.
			const others = zone === "across" ? [] : items;
			const item = others.length < MOST[zone] ? this.newItem(zone, field, others) : null;
			if (!item) MessageToast.show(others.length < MOST[zone] ? this.getText("fieldTwice", [this.fieldText(field)]) : this.getText("areaFull"));
			this.change(item ? { [zone]: inserted(others, at, item) } : {});
		},

		change(values) {
			assign(this.getModel("list"), values);
			this.load();
		},

		// ---- Dragging ---------------------------------------------------------------------

		/** The field a dragged entry stands for, and the area it was in. */
		dragged(control) {
			const context = control.getBindingContext("list");
			const [, from, index] = context.getPath().split("/");
			return { field: context.getProperty("field"), ...(ZONES.includes(from) ? { from, index: Number(index) } : {}) };
		},
		onDrop(event) {
			const { draggedControl, droppedControl, dropPosition, dragSession } = event.getParameters();
			// An area takes drops on its entries and on the room around them. Both report a drop on an entry; the first knows the position.
			if (dragSession === this._dropped) return;
			this._dropped = dragSession;
			const target = event.getSource().getParent();
			const zone = target.data("zone");
			const context = droppedControl === target ? null : droppedControl.getBindingContext("list");
			const at = context ? Number(context.getPath().split("/").pop()) + (dropPosition === "After" ? 1 : 0) : Infinity;
			this.place(this.dragged(draggedControl), zone, at);
		},
		/** Dragging a field back to the list takes it out of the report. */
		onDropBack(event) {
			const { from, index } = this.dragged(event.getParameter("draggedControl"));
			if (from) this.change({ [from]: without(this.zone(from), index) });
		},

		// ---- Without dragging -------------------------------------------------------------

		onField(event) {
			const item = event.getSource();
			const { field } = this.dragged(item);
			const sheet = new ActionSheet({
				title: this.fieldText(field), placement: "HorizontalPreferredRight",
				buttons: this.zonesFor(field).map((zone) => new Button({ text: this.getText(`addTo_${zone}`), press: () => this.place({ field }, zone) })),
				afterClose: () => sheet.destroy()
			});
			this.getView().addDependent(sheet);
			sheet.openBy(item);
		},

		onRemove(event) {
			const { from, index } = this.dragged(event.getParameter("listItem"));
			this.change({ [from]: without(this.zone(from), index) });
		},

		/** Settings of a placed field, with its position. */
		onSettings(event) {
			const item = event.getSource();
			const { field, from: zone, index } = this.dragged(item);
			const type = this.typeOf(field);
			const current = () => this.zone(zone)[index];
			const set = (values) => this.change({ [zone]: this.zone(zone).map((entry, i) => (i === index ? { ...entry, ...values } : entry)) });
			const controls = [];
			const choose = (label, key, choices, prefix, onChange) => {
				const select = new Select({
					width: "100%", selectedKey: current()[key], items: choices.map((choice) => new Item({ key: choice, text: this.getText(`${prefix}_${choice}`) })),
					change: () => onChange(select.getSelectedKey())
				});
				controls.push(new Label({ text: this.getText(label), labelFor: select }), select);
			};
			if (zone === "filters") {
				controls.push(reportFilter.create(this, { meta: this._meta, source: this.getModel("list").getProperty("/source"), filter: current(), onChange: (filter) => this.change({ filters: this.zone(zone).map((f, i) => (i === index ? filter : f)) }) }));
			} else if (zone === "values") {
				if (type !== "count") choose("calculateAs", "fn", this._meta.functions[type], "fn", (fn) => set({ fn }));
				choose("sortRows", "sort", ["none", "desc", "asc"], "sort", (sort) => this.change({ values: this.zone("values").map((v, i) => ({ ...v, sort: i === index ? sort : "none" })) }));
			} else if (type === "date") choose("groupBy", "grain", ["day", "month", "quarter", "year"], "grain", (grain) => set({ grain }));

			const move = (by, text, icon) => new Button({
				text: this.getText(text), icon: `sap-icon://${icon}`, type: "Transparent", enabled: Boolean(this.zone(zone)[index + by]),
				press: () => { this.closeSettings(); this.place({ field, from: zone, index }, zone, by < 0 ? index - 1 : index + 2); }
			});
			if (this.zone(zone).length > 1) controls.push(new HBox({ items: [move(-1, "moveUp", "slim-arrow-up"), move(1, "moveDown", "slim-arrow-down")] }));
			if (!controls.length) return;
			this.closeSettings();
			const first = controls.find((control) => !control.isA("sap.m.Label"));
			const popover = new ResponsivePopover({
				title: this.fieldText(field), placement: "Auto", contentWidth: "20rem", initialFocus: first.isA("sap.m.FlexBox") ? first.getItems()[0] : first, content: new VBox({ items: controls }).addStyleClass("sapUiSmallMargin"),
				endButton: new Button({ text: this.getText("close"), press: () => popover.close() }),
				afterClose: () => popover.destroy()
			});
			this._settings = popover;
			this.getView().addDependent(popover);
			popover.openBy(item);
		},
		closeSettings() {
			if (this._settings && !this._settings.isDestroyed()) this._settings.close();
			this._settings = null;
		},

		/** The setting of a placed field in a few words, under its name. */
		settingText(zone, item, source) {
			if (!item || !source) return "";
			const type = item.field === "records" ? "count" : this._meta.sources[source].fields[item.field]?.type;
			if (zone === "filters") return report.filterText(this.bundle(), { ...this._meta.sources[source].fields[item.field], field: item.field }, item);
			if (zone !== "values") return item.grain ? this.getText(`grain_${item.grain}`) : "";
			return [type === "count" ? "" : this.getText(`fn_${item.fn}`), item.sort && item.sort !== "none" ? this.getText(`sort_${item.sort}`) : ""].filter(Boolean).join(" · ");
		},

		// ---- Preview, saving --------------------------------------------------------------

		definition() {
			const { source, rows, across, values, filters, subtotals } = this.getModel("list").getData();
			const at = values.findIndex((v) => v.sort && v.sort !== "none");
			return {
				source, rows, across: across[0] ?? null, values: values.map(({ field, fn }) => ({ field, fn })), filters, subtotals: Boolean(subtotals),
				sort: at < 0 ? null : { value: at, descending: values[at].sort === "desc" }
			};
		},

		/** Shows the figures shortly after the last change, so dragging several fields asks once. */
		load() {
			clearTimeout(this._timer);
			const { rows, values } = this.getModel("list").getData();
			if (!rows.length && !values.length) { this.showNothing(); return; }
			this._timer = setTimeout(() => { if (this._isShown) this.run(this.definition()); }, WAIT);
		},

		remember() {
			const saved = JSON.stringify(this.definition());
			this.watchChanges(() => JSON.stringify(this.definition()) !== saved);
		},

		onSubtotals() { this.load(); },
		onDownload() { this.downloadReport(this.getModel("list").getProperty("/heading"), this.definition()); },
		onOpenReport() { this.confirmLeave(() => this.getRouter().navTo("report", { id: this.getModel("list").getProperty("/id") })); },
		toReports() { this.getRouter().navTo("list", { resource: "reports" }); },
		onBack() { this.confirmLeave(() => this.toReports()); },

		onSave() {
			const data = this.getModel("list").getData();
			const name = new Input({ value: data.name, maxLength: 120, required: true, width: "100%" });
			const description = new TextArea({ value: data.description, maxLength: 500, rows: 2, width: "100%" });
			const isShared = new CheckBox({ text: this.getText("field_isShared"), selected: data.isShared });
			const save = async (asNew) => {
				const body = { name: name.getValue().trim(), description: description.getValue().trim(), isShared: isShared.getSelected(), definition: this.definition() };
				name.setValueState("None");
				dialog.setBusy(true);
				try {
					const saved = asNew ? await api.post("api/reports", body) : await api.patch(`api/reports/${data.id}`, { ...body, version: data.version });
					dialog.close();
					assign(this.getModel("list"), { id: saved.id, name: saved.name, description: saved.description ?? "", isShared: saved.isShared, version: saved.version, canEdit: true, heading: saved.name });
					this.remember();
					MessageToast.show(this.getText("saved"));
					if (asNew) {
						this._id = String(saved.id);
						this._savedId = this._id;
						this.getRouter().navTo("reportBuilder", { id: saved.id }, true);
					}
				} catch (error) {
					if (error.fields?.name) name.setValueState("Error").setValueStateText(error.fields.name).focus();
					else this.showError(error);
				} finally {
					dialog.setBusy(false);
				}
			};
			const dialog = new Dialog({
				title: this.getText("saveReport"), contentWidth: "28rem", initialFocus: name,
				content: new VBox({
					items: [new Label({ text: this.getText("field_name"), labelFor: name, required: true }), name, new Label({ text: this.getText("field_description"), labelFor: description }), description, isShared, new Text({ text: this.getText("sharedHint") })]
				}).addStyleClass("sapUiSmallMargin"),
				buttons: [
					...(data.id && !data.canEdit ? [] : [new Button({ text: this.getText("save"), type: "Emphasized", press: () => save(!data.id) })]),
					...(data.id ? [new Button({ text: this.getText("saveAsNew"), type: data.canEdit ? "Default" : "Emphasized", press: () => save(true) })] : []),
					new Button({ text: this.getText("cancel"), press: () => dialog.close() })
				],
				afterClose: () => dialog.destroy()
			});
			this.getView().addDependent(dialog);
			dialog.open();
		}
	});
});
