sap.ui.define([
	"sap/m/Button",
	"sap/m/CheckBox",
	"sap/m/DatePicker",
	"sap/m/Dialog",
	"sap/m/Input",
	"sap/m/Label",
	"sap/m/Select",
	"sap/ui/core/Item",
	"sap/ui/layout/form/ColumnLayout",
	"sap/ui/layout/form/Form",
	"sap/ui/layout/form/FormContainer",
	"sap/ui/layout/form/FormElement",
	"sap/ui/model/json/JSONModel"
], (Button, CheckBox, DatePicker, Dialog, Input, Label, Select, Item, ColumnLayout, Form, FormContainer, FormElement, JSONModel) => {
	"use strict";

	const FIELDS = [
		"conditionTypeId", "spaceId", "calculation", "amount", "frequency", "timing", "billingDay", "validFrom", "validTo", "freeMonths",
		"escalationKind", "escalationValue", "escalationEveryMonths", "escalationCompounds", "firstIncreaseOn", "applyTo", "applyMonths", "outputTaxCodeId", "withholdingTaxCodeId"
	];
	const NUMBERS = ["amount", "billingDay", "freeMonths", "escalationValue", "escalationEveryMonths", "applyMonths"];
	const REFS = ["conditionTypeId", "spaceId", "outputTaxCodeId", "withholdingTaxCodeId"];
	const NEEDED = ["conditionTypeId", "calculation", "amount", "frequency"];

	// A list shows nothing for an empty key, so "none" and "all spaces" need a key of their own.
	const OPTIONAL = ["spaceId", "escalationKind", "outputTaxCodeId", "withholdingTaxCodeId"];
	const NONE = "none";

	const REPEATING = "${c>/isRepeating}";
	const isUpfront = (kind) => kind === "deposit" || kind === "advance";

	/**
	 * Opens the entry form for one condition.
	 * @param {object} controller page controller
	 * @param {object} options
	 * @param {object} options.condition values to start from
	 * @param {boolean} options.isNew decides the title
	 * @param {object} options.choices lists of types, spaces and tax codes
	 * @param {function} options.taxesFor tax codes a condition type starts with
	 * @param {function} options.check asks the server with the entered values and the names of those that changed; resolves to messages by field, empty when all is well
	 * @param {function} options.onDone receives the same two
	 */
	return (controller, { condition, isNew, choices, taxesFor, check, onDone }) => {
		const text = (key) => controller.getText(key);
		const start = {};
		for (const name of FIELDS) {
			const value = condition[name];
			start[name] = name === "escalationCompounds" ? Boolean(value)
				: value === null || value === undefined ? "" : NUMBERS.includes(name) && String(value).includes(".") ? String(value).replace(/\.?0+$/, "") : String(value);
		}
		if (start.freeMonths === "0") start.freeMonths = "";
		for (const name of OPTIONAL) start[name] ||= NONE;
		const model = new JSONModel({ values: start, errors: {}, ...choices });
		model.setSizeLimit(2000);
		const get = (name) => model.getProperty(`/values/${name}`);
		const set = (name, value) => model.setProperty(`/values/${name}`, value);
		const controls = {};

		/** Shows the fields and choices that fit what is entered. */
		const adjust = () => {
			const kind = choices.conditionTypes.find((type) => String(type.key) === get("conditionTypeId"))?.kind;
			const upfront = isUpfront(kind);
			if (upfront) set("frequency", "one_time");
			if (!upfront && get("calculation") === "rent_months") set("calculation", "fixed");
			const enumItems = (name, keys) => keys.map((key) => ({ key, text: text(`enum_${name}_${key}`) }));
			model.setProperty("/calculations", enumItems("calculation", upfront ? ["rent_months", "fixed", "per_area"] : ["per_area", "fixed"]));
			const calculation = get("calculation");
			const isRepeating = get("frequency") !== "one_time";
			model.setProperty("/isUpfront", upfront);
			model.setProperty("/isAdvance", kind === "advance");
			model.setProperty("/isRepeating", isRepeating);
			model.setProperty("/amountLabel", text(calculation === "rent_months" ? "monthsLabel" : isRepeating ? "field_amount" : "colAmount"));
		};
		const onType = () => {
			const type = choices.conditionTypes.find((t) => String(t.key) === get("conditionTypeId"));
			for (const [name, value] of Object.entries(taxesFor(type))) set(name, value ? String(value) : NONE);
			if (isUpfront(type?.kind) && !get("amount")) set("calculation", "rent_months");
			if (!isUpfront(type?.kind) && get("frequency") === "one_time") set("frequency", "monthly");
			if (type?.kind === "advance" && !get("applyTo")) set("applyTo", "last");
		};

		const change = (name) => {
			model.setProperty(`/errors/${name}`, "");
			if (name === "conditionTypeId") onType();
			// Most advances cover as many months as they are worth.
			if (name === "amount" && model.getProperty("/isAdvance") && get("calculation") === "rent_months" && !get("applyMonths")) set("applyMonths", get("amount"));
			adjust();
		};
		const state = (name) => ({
			width: "100%",
			valueState: { path: `c>/errors/${name}`, formatter: (message) => (message ? "Error" : "None") },
			valueStateText: `{c>/errors/${name}}`
		});
		const element = (name, control, { visible, label = `field_${name}`, required = NEEDED.includes(name) } = {}) => {
			controls[name] = control;
			return new FormElement({
				label: new Label({ text: label.startsWith("{") ? label : text(label), required }), fields: [control], ...(visible ? { visible } : {})
			});
		};
		const input = (name, options = {}) => element(name, new Input({
			...state(name), value: `{c>/values/${name}}`, textAlign: "End", placeholder: options.hint ? text(options.hint) : "", change: () => change(name)
		}), options);
		const date = (name, options = {}) => element(name, new DatePicker({
			...state(name), value: `{c>/values/${name}}`, valueFormat: "yyyy-MM-dd", displayFormat: "medium", placeholder: text(options.hint || "wholeLease"),
			change: (event) => {
				change(name);
				if (!event.getParameter("valid")) model.setProperty(`/errors/${name}`, text("badDate"));
			}
		}), options);
		const select = (name, items, options = {}) => element(name, new Select({
			...state(name), selectedKey: `{c>/values/${name}}`, forceSelection: false, change: () => change(name),
			...(Array.isArray(items) ? { items: items.map(([key, label]) => new Item({ key, text: text(label) })) }
				: { items: { path: `c>/${items}`, templateShareable: false, template: new Item({ key: "{c>key}", text: "{c>text}" }) } })
		}), options);
		const options = (name, keys) => keys.map((key) => [key, `enum_${name}_${key}`]);
		const none = [[NONE, "none"]];

		const group = (title, formElements, visible) => new FormContainer({ title: text(title), formElements, ...(visible ? { visible } : {}) });
		const form = new Form({
			editable: true,
			layout: new ColumnLayout({ columnsM: 2, columnsL: 2, columnsXL: 2 }),
			formContainers: [
				group("groupAmount", [
					select("conditionTypeId", "conditionTypes"),
					select("calculation", "calculations"),
					input("amount", { label: "{c>/amountLabel}" }),
					select("spaceId", "spaces", { label: "colAppliesTo", visible: "{= ${c>/values/calculation} !== 'rent_months' }" }),
					select("applyTo", options("applyTo", ["first", "last"]), { visible: "{c>/isAdvance}", required: true }),
					input("applyMonths", { visible: "{c>/isAdvance}", required: true })
				]),
				group("groupBilling", [
					select("frequency", options("frequency", ["monthly", "quarterly", "semiannual", "annual", "one_time"]), { visible: "{= !${c>/isUpfront} }" }),
					select("timing", options("timing", ["advance", "arrears"]), { visible: `{= ${REPEATING} }` }),
					input("billingDay", { visible: `{= ${REPEATING} }`, hint: "wholePeriod" }),
					date("validFrom"),
					date("validTo", { visible: `{= ${REPEATING} }` }),
					input("freeMonths", { visible: `{= ${REPEATING} }` })
				]),
				group("groupIncrease", [
					select("escalationKind", [...none, ...options("escalationKind", ["percent", "amount"])]),
					input("escalationValue", { visible: "{= ${c>/values/escalationKind} !== 'none' }", required: true }),
					input("escalationEveryMonths", { visible: "{= ${c>/values/escalationKind} !== 'none' }", required: true }),
					element("escalationCompounds", new CheckBox({ selected: "{c>/values/escalationCompounds}" }), { visible: "{= ${c>/values/escalationKind} === 'percent' }" }),
					date("firstIncreaseOn", { visible: "{= ${c>/values/escalationKind} !== 'none' }", hint: "firstIncreaseHint" })
				], `{= ${REPEATING} }`),
				group("groupTax", [select("outputTaxCodeId", "outputTaxes"), select("withholdingTaxCodeId", "withholdingTaxes")])
			]
		});

		/** Marks fields and moves to the first one. Returns whether there were any. */
		const showErrors = (errors) => {
			model.setProperty("/errors", { ...errors });
			const first = FIELDS.find((name) => errors[name]);
			if (first) controls[first].focus();
			return Boolean(first);
		};

		const collect = () => {
			const values = { ...condition };
			for (const name of FIELDS) {
				const value = get(name);
				if (name === "escalationCompounds") values[name] = value;
				else if (!String(value ?? "").trim() || (OPTIONAL.includes(name) && value === NONE)) values[name] = null;
				else values[name] = REFS.includes(name) ? Number(value) : NUMBERS.includes(name) ? value.replace(/,/g, "").trim() : value;
			}
			return values;
		};

		const done = async () => {
			const errors = {};
			for (const name of ["validFrom", "validTo", "firstIncreaseOn"]) if (model.getProperty(`/errors/${name}`) === text("badDate")) errors[name] = text("badDate");
			for (const name of NEEDED) if (!get(name)) errors[name] = text("requiredField");
			if (showErrors(errors)) return;
			dialog.setBusy(true);
			try {
				const values = collect();
				const old = JSON.parse(before);
				const changed = FIELDS.filter((name) => get(name) !== old[name]);
				if (!showErrors(await check(values, changed))) {
					dialog.close();
					onDone(values, changed);
				}
			} catch (error) {
				controller.showError(error);
			} finally {
				if (!dialog.isDestroyed()) dialog.setBusy(false);
			}
		};
		const before = JSON.stringify(start);
		const leave = () => (JSON.stringify(model.getProperty("/values")) === before ? dialog.close() : controller.confirmDiscard(() => dialog.close()));

		const dialog = new Dialog({
			title: controller.getText(isNew ? "newTitle" : "editTitle", [text("condition")]),
			contentWidth: "52rem", busyIndicatorDelay: 200, content: form,
			beginButton: new Button({ text: text(isNew ? "add" : "apply"), type: "Emphasized", press: done }),
			endButton: new Button({ text: text("cancel"), press: leave }),
			escapeHandler: (promise) => { promise.reject(); leave(); },
			afterClose: () => dialog.destroy()
		});
		dialog.setModel(model, "c");
		controller.getView().addDependent(dialog);
		dialog.addStyleClass(controller.getOwnerComponent().getContentDensityClass());
		adjust();
		dialog.open();
	};
});
