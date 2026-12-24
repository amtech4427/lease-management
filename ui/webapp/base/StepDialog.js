sap.ui.define([
	"sap/m/Button",
	"sap/m/DatePicker",
	"sap/m/Dialog",
	"sap/m/Label",
	"sap/m/Select",
	"sap/m/Text",
	"sap/m/TextArea",
	"sap/m/VBox",
	"sap/ui/core/Item"
], (Button, DatePicker, Dialog, Label, Select, Text, TextArea, VBox, Item) => {
	"use strict";

	/**
	 * Asks for the one thing a step needs, a comment or a date, and stays open until the server accepts it. A date can come with a reason.
	 * @param {object} controller page controller
	 * @param {object} options
	 * @param {string} options.field name of the entry in the server's messages
	 * @param {boolean} [options.isDate] a date instead of a comment
	 * @param {boolean} [options.withReason] also asks for a reason, which is then required
	 * @param {object} [options.choices] { label, items: { key, text } } to choose one of first
	 * @param {function} options.send receives the entry, the reason and the key chosen, and returns a promise
	 */
	return (controller, { title, text, action, label, field, required = false, isDate = false, withReason = false, value = "", choices = null, send, onDone }) => {
		const input = isDate
			? new DatePicker({ width: "100%", value, valueFormat: "yyyy-MM-dd", displayFormat: "medium", required })
			: new TextArea({ width: "100%", rows: 4, maxLength: 1000, required });
		const reason = withReason ? new TextArea({ width: "100%", rows: 3, maxLength: 1000, required: true }) : null;
		const choice = choices ? new Select({ width: "100%", items: choices.items.map(({ key, text: name }) => new Item({ key: String(key), text: name })) }) : null;
		const mark = (message, control = input) => {
			control.setValueState(message ? "Error" : "None").setValueStateText(message || "");
			if (message) control.focus();
			return Boolean(message);
		};
		const save = async () => {
			const entered = input.getValue().trim();
			if (mark(required && !entered ? controller.getText("requiredField") : isDate && entered && !input.isValidValue() ? controller.getText("badDate") : "")) return;
			if (reason && mark(reason.getValue().trim() ? "" : controller.getText("requiredField"), reason)) return;
			dialog.setBusy(true);
			try {
				await send(entered || null, reason?.getValue().trim(), choice?.getSelectedKey());
				dialog.close();
				onDone();
			} catch (error) {
				if (!mark(error.fields?.[field])) controller.showError(error);
			} finally {
				if (!dialog.isDestroyed()) dialog.setBusy(false);
			}
		};
		const dialog = new Dialog({
			title, contentWidth: "30rem", busyIndicatorDelay: 200, initialFocus: input,
			content: new VBox({
				items: [
					new Text({ text }), ...(choice ? [new Label({ text: choices.label, labelFor: choice }).addStyleClass("sapUiSmallMarginTop"), choice] : []),
					new Label({ text: label, labelFor: input, required }).addStyleClass("sapUiSmallMarginTop"), input,
					...(reason ? [new Label({ text: controller.getText("field_reason"), labelFor: reason, required: true }).addStyleClass("sapUiSmallMarginTop"), reason] : [])
				]
			}).addStyleClass("sapUiSmallMargin"),
			beginButton: new Button({ text: action, type: "Emphasized", press: save }),
			endButton: new Button({ text: controller.getText("cancel"), press: () => dialog.close() }),
			afterClose: () => dialog.destroy()
		});
		controller.getView().addDependent(dialog);
		dialog.addStyleClass(controller.getOwnerComponent().getContentDensityClass());
		dialog.open();
	};
});
