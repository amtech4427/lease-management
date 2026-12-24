sap.ui.define([
	"sap/m/Button", "sap/m/ComboBox", "sap/m/Dialog", "sap/m/Input", "sap/m/Label", "sap/m/MultiComboBox", "sap/m/Select", "sap/m/Switch", "sap/m/Text", "sap/m/TextArea", "sap/m/VBox", "sap/ui/Device", "sap/ui/core/Item"
], (Button, ComboBox, Dialog, Input, Label, MultiComboBox, Select, Switch, Text, TextArea, VBox, Device, Item) => {
	"use strict";

	const itemsOf = (items) => items.map(({ key, text }) => new Item({ key: String(key), text }));
	/** For each kind of field: the control, how to read it, and whether it can show an error. */
	const KINDS = {
		text: (f) => { const c = new Input({ width: "100%", value: f.value ?? "", placeholder: f.placeholder }); return [c, () => c.getValue().trim()]; },
		password: (f) => { const c = new Input({ width: "100%", type: "Password", value: "" }); c.addEventDelegate({ onAfterRendering: () => c.getFocusDomRef()?.setAttribute("autocomplete", "new-password") }); return [c, () => c.getValue(), f]; },
		long: (f) => { const c = new TextArea({ width: "100%", rows: 3, maxLength: 500, value: f.value ?? "" }); return [c, () => c.getValue().trim()]; },
		choice: (f) => { const c = new Select({ width: "100%", items: itemsOf(f.items), selectedKey: f.value ?? "" }); return [c, () => c.getSelectedKey()]; },
		search: (f) => { const c = new ComboBox({ width: "100%", items: itemsOf(f.items), value: f.value ?? "", filterSecondaryValues: false }); return [c, () => c.getValue().trim()]; },
		several: (f) => { const c = new MultiComboBox({ width: "100%", items: itemsOf(f.items), selectedKeys: (f.value ?? []).map(String) }); return [c, () => c.getSelectedKeys().map(Number)]; },
		yesNo: (f) => { const c = new Switch({ state: Boolean(f.value), customTextOn: " ", customTextOff: " " }); return [c, () => c.getState()]; }
	};

	/**
	 * A small form of the system page.
	 * @param {object} controller page controller
	 * @param {object} options
	 * @param {object[]} options.fields { name, label, kind, value, items, required, hint }
	 * @param {function} options.send gets the values; its errors for each field are shown at the field
	 */
	return (controller, { title, intro, fields, saveText, send, onDone }) => {
		const getText = (key) => controller.getText(key);
		const parts = fields.map((f) => {
			const [control, read] = KINDS[f.kind ?? "text"](f);
			return { ...f, control, read, items: [new Label({ text: f.label, required: Boolean(f.required), labelFor: control }).addStyleClass("sapUiSmallMarginTop"), control, ...(f.hint ? [new Text({ text: f.hint }).addStyleClass("leaseHint")] : [])] };
		});
		const mark = (errors) => {
			for (const { name, control } of parts) if (control.setValueState) control.setValueState(errors[name] ? "Error" : "None").setValueStateText(errors[name] || "");
			const first = parts.find(({ name }) => errors[name]);
			first?.control.focus();
			return Boolean(first);
		};
		const save = async () => {
			const values = Object.fromEntries(parts.map(({ name, read }) => [name, read()]));
			if (mark(Object.fromEntries(parts.filter(({ name, required }) => required && !values[name]).map(({ name }) => [name, getText("requiredField")])))) return;
			dialog.setBusy(true);
			try {
				await send(values);
				dialog.close();
				onDone?.();
			} catch (error) {
				if (!mark(error.fields || {})) controller.showError(error);
			} finally {
				if (!dialog.isDestroyed()) dialog.setBusy(false);
			}
		};
		const dialog = new Dialog({
			title, contentWidth: "30rem", stretch: Device.system.phone, busyIndicatorDelay: 200,
			content: new VBox({ items: [...(intro ? [new Text({ text: intro })] : []), ...parts.flatMap(({ items }) => items)] }).addStyleClass("sapUiSmallMargin"),
			beginButton: new Button({ text: saveText ?? getText("save"), type: "Emphasized", press: save }),
			endButton: new Button({ text: getText("cancel"), press: () => dialog.close() }),
			afterClose: () => dialog.destroy()
		});
		controller.getView().addDependent(dialog);
		dialog.addStyleClass(controller.getOwnerComponent().getContentDensityClass());
		dialog.open();
	};
});
