sap.ui.define([
	"sap/m/CheckBox",
	"sap/m/ComboBox",
	"sap/m/DatePicker",
	"sap/m/Input",
	"sap/m/Label",
	"sap/m/Select",
	"sap/m/TextArea",
	"sap/ui/core/Item",
	"sap/ui/layout/form/ColumnLayout",
	"sap/ui/layout/form/Form",
	"sap/ui/layout/form/FormContainer",
	"sap/ui/layout/form/FormElement",
	"sap/ui/model/json/JSONModel",
	"lease/ui/base/api",
	"lease/ui/base/LookupDialog",
	"lease/ui/base/LookupInput"
], (CheckBox, ComboBox, DatePicker, Input, Label, Select, TextArea, Item, ColumnLayout, Form, FormContainer, FormElement, JSONModel, api, openLookup, LookupInput) => {
	"use strict";

	const HINTS = { countryCode: "countryHint" };
	const asText = (value) => (value === null || value === undefined ? "" : String(value));
	// Stored amounts have four decimals; people should not have to edit the zeros.
	const asEntered = (field, value) => (field.type === "decimal" ? asText(value).replace(/\.?0+$/, "") : asText(value));

	/**
	 * An entry form for one record, built from the description of its type.
	 * Used by the record page, and by the dialogs for new records and parts.
	 */
	return class RecordForm {
		/**
		 * @param {object} controller page controller, for texts
		 * @param {string} name record type
		 * @param {object[]} sections groups of field names
		 * @param {string[]} [hidden] fields that are already decided, such as the parent
		 */
		constructor(controller, name, sections, hidden = []) {
			this.controller = controller;
			this.name = name;
			this.resource = controller.getResource(name);
			this.sections = sections.map((section) => ({ ...section, fields: section.fields.filter((f) => !hidden.includes(f)) }));
			this.names = this.sections.flatMap((section) => section.fields);
			this.model = new JSONModel({ values: {}, texts: {}, errors: {}, options: {} });
			this.model.setSizeLimit(2000);
			this.controls = {};
		}

		/** Starts a new record, or editing an existing one. */
		async start({ record = null, presets = {} } = {}) {
			this.record = record;
			this.presets = presets;
			this.invalid = {};
			const values = {};
			for (const name of this.names) {
				const field = this.resource.fields[name];
				const value = record ? record[name] : presets[name];
				values[name] = field.type === "bool" ? Boolean(value) : asEntered(field, value);
			}
			this.original = { ...values };
			const texts = record ? Object.fromEntries(this.lookups().map((n) => [n, record[`${n}Text`] ?? ""])) : {};
			this.model.setData({ values, texts, errors: {}, options: {} });
			await Promise.all(this.editable().filter((n) => this.resource.fields[n].type === "ref" && !this.resource.fields[n].lookup).map((n) => this.loadOptions(n)));
			if (!record) await Promise.all(this.lookups().filter((n) => values[n]).map((n) => this.loadText(n)));
			// What the form chose by itself is not something the user would lose.
			this.original = record ? this.original : { ...this.model.getProperty("/values") };
		}

		editable() {
			return this.names.filter((name) => !(this.record && (this.resource.fields[name].createOnly || this.resource.fields[name].onlyNew)));
		}

		/** Fields chosen in a search dialog, because their lists grow long. */
		lookups() { return this.names.filter((name) => this.resource.fields[name].lookup); }

		/** The text of an entry that was decided before the form opened. */
		async loadText(name) {
			const { items } = await api.get(`api/options/${this.name}/${name}?id=${this.model.getProperty(`/values/${name}`)}`);
			this.model.setProperty(`/texts/${name}`, items[0]?.text ?? "");
			if (!items.length) this.model.setProperty(`/values/${name}`, "");
		}

		openLookup(name) {
			const field = this.resource.fields[name];
			const values = { ...this.record, ...this.presets, ...this.model.getProperty("/values") };
			openLookup(this.controller, {
				path: `${this.name}/${name}`, columns: field.lookup, title: this.controller.getText(`field_${name}`), canClear: !field.required && Boolean(values[name]),
				query: Object.fromEntries(field.dependsOn.filter((n) => values[n]).map((n) => [n, values[n]])),
				onChoose: (entry) => {
					this.model.setProperty(`/values/${name}`, entry ? String(entry.key) : "");
					this.model.setProperty(`/texts/${name}`, entry?.text ?? "");
					this.onChange(name);
				}
			});
		}

		async loadOptions(name) {
			const field = this.resource.fields[name];
			const values = { ...this.record, ...this.presets, ...this.model.getProperty("/values") };
			const query = new URLSearchParams(field.dependsOn.filter((n) => values[n]).map((n) => [n, values[n]]));
			let items = (await api.get(`api/options/${this.name}/${name}?${query}`)).items.map((i) => ({ key: String(i.key), text: i.text }));
			const current = this.model.getProperty(`/values/${name}`);
			// A value that is blocked by now stays visible, or saving would silently clear it.
			if (this.record && current === asText(this.record[name]) && current && !items.some((i) => i.key === current))
				items = [{ key: current, text: this.record[`${name}Text`] }, ...items];
			this.model.setProperty(`/options/${name}`, items);
			if (current && !items.some((i) => i.key === current)) this.model.setProperty(`/values/${name}`, "");
			if (!this.record && field.required && items.length === 1 && !this.model.getProperty(`/values/${name}`)) {
				this.model.setProperty(`/values/${name}`, items[0].key);
				await this.refreshDependents(name);
			}
		}

		refreshDependents(changed) {
			return Promise.all(this.editable().filter((n) => this.resource.fields[n].dependsOn?.includes(changed) && !this.resource.fields[n].lookup).map((n) => this.loadOptions(n)));
		}

		onChange(name, isValid = true, message = "badChoice") {
			this.invalid[name] = !isValid;
			this.model.setProperty(`/errors/${name}`, isValid ? "" : this.controller.getText(message));
			this.refreshDependents(name).catch((error) => this.controller.showError(error));
		}

		createControl(name) {
			const field = this.resource.fields[name];
			const path = `edit>/values/${name}`;
			const state = {
				valueState: { path: `edit>/errors/${name}`, formatter: (message) => (message ? "Error" : "None") },
				valueStateText: `{edit>/errors/${name}}`,
				width: "100%"
			};
			const text = (key) => this.controller.getText(key);
			const placeholder = field.numbered ? text("codeHint") : field.defaulted && !this.forRecord ? text(HINTS[name])
				: this.name === "user-roles" && name === "companyCodeId" ? text("allCompaniesHint") : "";
			switch (field.type) {
				case "bool":
					return new CheckBox({ selected: `{${path}}` });
				case "enum":
					return new Select({
						...state, selectedKey: `{${path}}`, forceSelection: false, change: () => this.onChange(name),
						items: field.values.map((value) => new Item({ key: value, text: text(`enum_${name}_${value}`) }))
					});
				case "ref":
					if (field.lookup) return new LookupInput({ ...state, value: `{edit>/texts/${name}}`, placeholder: text("lookupHint"), valueHelpRequest: () => this.openLookup(name) });
					return new ComboBox({
						...state, selectedKey: `{${path}}`, placeholder,
						items: { path: `edit>/options/${name}`, templateShareable: false, template: new Item({ key: "{edit>key}", text: "{edit>text}" }) },
						filterSecondaryValues: true,
						change: (event) => {
							const box = event.getSource();
							this.onChange(name, !box.getValue() || Boolean(box.getSelectedKey()));
						}
					}).setFilterFunction((term, item) => item.getText().toLowerCase().includes(term.toLowerCase()));
				case "date":
					return new DatePicker({
						...state, value: `{${path}}`, valueFormat: "yyyy-MM-dd", displayFormat: "medium",
						change: (event) => this.onChange(name, event.getParameter("valid"), "badDate")
					});
				default:
					if (field.multiline) return new TextArea({ ...state, value: `{${path}}`, rows: field.max > 5000 ? 24 : 4, maxLength: field.max, change: () => this.onChange(name) });
					return new Input({
						...state, value: `{${path}}`, placeholder, maxLength: field.max && field.type !== "int" && field.type !== "decimal" ? field.max : 0,
						type: { password: "Password", email: "Email" }[field.type] || "Text",
						textAlign: ["int", "decimal"].includes(field.type) ? "End" : "Initial",
						change: () => this.onChange(name)
					});
			}
		}

		/** @param {boolean} forRecord true when changing an existing record, which leaves out fields fixed at creation */
		createContent({ forRecord, columns = 1 }) {
			this.forRecord = forRecord;
			const form = new Form({
				editable: true,
				layout: new ColumnLayout({ columnsM: columns, columnsL: columns, columnsXL: columns }),
				formContainers: this.sections.map((section) => new FormContainer({
					title: section.title && columns > 1 ? this.controller.getText(section.title) : "",
					formElements: section.fields.filter((name) => !(forRecord && (this.resource.fields[name].createOnly || this.resource.fields[name].onlyNew))).map((name) => {
						const field = this.resource.fields[name];
						const control = this.createControl(name);
						this.controls[name] = control;
						const required = field.required || (forRecord && (field.numbered || field.defaulted));
						const visible = name === "copyFromId" ? { path: "edit>/values/startWith", formatter: (value) => value === "copy" } : true;
						return new FormElement({ visible, label: new Label({ text: this.controller.getText(`field_${name}`), required }), fields: [control] });
					})
				}))
			});
			form.setModel(this.model, "edit");
			return form;
		}

		changed() {
			const values = this.model.getProperty("/values");
			return this.editable().filter((name) => {
				const value = values[name];
				return (typeof value === "string" ? value.trim() : value) !== this.original[name];
			});
		}

		isDirty() { return this.changed().length > 0 || Object.values(this.invalid).some(Boolean); }

		/** Values to send, or null after marking what needs correcting. */
		collect() {
			const values = this.model.getProperty("/values");
			const errors = {};
			for (const name of this.editable()) {
				const field = this.resource.fields[name];
				const needed = field.required || (this.record && (field.numbered || field.defaulted));
				if (this.invalid[name]) errors[name] = this.controller.getText(field.type === "date" ? "badDate" : "badChoice");
				else if (needed && field.type !== "bool" && !String(values[name] ?? "").trim()) errors[name] = this.controller.getText("requiredField");
			}
			if (this.showErrors(errors)) return null;
			const body = {};
			for (const name of this.record ? this.changed() : this.editable()) {
				const field = this.resource.fields[name];
				const value = values[name];
				if (field.type === "bool") body[name] = value;
				else if (value.trim() === "") { if (this.record) body[name] = null; }
				else body[name] = field.type === "password" ? value : field.type === "decimal" || field.type === "int" ? value.replace(/,/g, "").trim() : value.trim();
			}
			return { ...this.presetsNotShown(), ...body };
		}

		presetsNotShown() {
			return Object.fromEntries(Object.entries(this.presets).filter(([name]) => !this.names.includes(name)));
		}

		/** Marks fields and focuses the first. Returns false when none of the messages belongs to this form. */
		showErrors(errors) {
			this.model.setProperty("/errors", { ...errors });
			const first = this.editable().find((name) => errors[name]);
			if (!first) return false;
			this.controls[first].focus();
			return true;
		}
	};
});
