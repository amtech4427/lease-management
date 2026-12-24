sap.ui.define(["sap/m/Button", "sap/m/ComboBox", "sap/m/Dialog", "sap/m/Label", "sap/m/Text", "sap/m/TextArea", "sap/m/VBox", "sap/ui/core/Item"], (Button, ComboBox, Dialog, Label, Text, TextArea, VBox, Item) => {
	"use strict";

	/**
	 * Asks for one entry of a list, and for a reason when needed. Stays open until the server accepts it.
	 * @param {object} controller page controller
	 * @param {object[]} options.items { key, text }
	 * @param {string} options.field name of the entry in the server's messages
	 * @param {boolean} [options.withReason]
	 * @param {function} options.send receives the key and the reason, and returns a promise
	 * @param {function} options.onDone receives the server's answer
	 */
	return (controller, { title, text, label, action, items, field, withReason = false, send, onDone }) => {
		const choice = new ComboBox({ width: "100%", required: true, items: items.map(({ key, text: name }) => new Item({ key: String(key), text: name })) });
		if (items.length === 1) choice.setSelectedKey(String(items[0].key));
		const reason = withReason ? new TextArea({ width: "100%", rows: 3, maxLength: 1000, required: true }) : null;
		const mark = (message, control = choice) => {
			control.setValueState(message ? "Error" : "None").setValueStateText(message || "");
			if (message) control.focus();
			return Boolean(message);
		};
		const save = async () => {
			if (mark(choice.getSelectedKey() ? "" : controller.getText("badChoice"))) return;
			if (reason && mark(reason.getValue().trim() ? "" : controller.getText("requiredField"), reason)) return;
			dialog.setBusy(true);
			try {
				const answer = await send(choice.getSelectedKey(), reason?.getValue().trim());
				dialog.close();
				onDone(answer);
			} catch (error) {
				if (!mark(error.fields?.[field]) && !(reason && mark(error.fields?.reason, reason))) controller.showError(error);
			} finally {
				if (!dialog.isDestroyed()) dialog.setBusy(false);
			}
		};
		const below = (control) => control.addStyleClass("sapUiSmallMarginTop");
		const dialog = new Dialog({
			title, contentWidth: "30rem", busyIndicatorDelay: 200, initialFocus: choice,
			content: new VBox({
				items: [new Text({ text }), below(new Label({ text: label, labelFor: choice, required: true })), choice, ...(reason ? [below(new Label({ text: controller.getText("field_reason"), labelFor: reason, required: true })), reason] : [])]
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
