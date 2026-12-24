sap.ui.define([
	"sap/m/Button",
	"sap/m/Dialog",
	"sap/m/MessageBox",
	"sap/m/MessageStrip",
	"sap/m/MessageToast",
	"lease/ui/base/api",
	"lease/ui/base/RecordForm"
], (Button, Dialog, MessageBox, MessageStrip, MessageToast, api, RecordForm) => {
	"use strict";

	/**
	 * Opens a dialog to add a record, or to change a part such as a rate.
	 * @param {object} controller page controller
	 * @param {object} options
	 * @param {string} options.name record type
	 * @param {object} [options.record] record to change; a new one when left out
	 * @param {object} [options.presets] values already known, such as the building of a new floor
	 * @param {string[]} [options.hidden] fields not to show
	 * @param {function} options.onSaved called with the saved record
	 */
	return async (controller, { name, record = null, presets = {}, hidden = [], onSaved }) => {
		const resource = controller.getResource(name);
		const form = new RecordForm(controller, name, resource.sections, hidden);
		const title = controller.getText(`one_${name}`);
		const content = form.createContent({ forRecord: Boolean(record) });
		const dated = resource.dated && !record;

		const save = async (acceptWarnings = false) => {
			const body = form.collect();
			if (!body) return;
			if (record && !Object.keys(body).length) { dialog.close(); return; }
			dialog.setBusy(true);
			try {
				const path = `api/data/${name}`;
				const saved = record ? await api.patch(`${path}/${record.id}`, { ...body, version: record.version }) : await api.post(path, { ...body, ...(acceptWarnings ? { acceptWarnings } : {}) });
				dialog.close();
				MessageToast.show(record ? controller.getText("saved") : controller.getText("created", [title]));
				onSaved(saved);
			} catch (error) {
				dialog.setBusy(false);
				if (error.code === "maybe_duplicate") {
					const create = controller.getText("createAnyway");
					MessageBox.warning(error.message, { actions: [create, MessageBox.Action.CANCEL], emphasizedAction: MessageBox.Action.CANCEL, onClose: (action) => { if (action === create) save(true); } });
				} else if (!form.showErrors(error.fields || {})) controller.showError(error);
			}
		};
		const leave = () => (form.isDirty() ? controller.confirmDiscard(() => dialog.close()) : dialog.close());

		const dialog = new Dialog({
			title: controller.getText(record ? "editTitle" : "newTitle", [title]),
			contentWidth: "30rem",
			busyIndicatorDelay: 200,
			content: [
				...(dated ? [new MessageStrip({ text: controller.getText("datedHint"), showIcon: true }).addStyleClass("sapUiSmallMargin")] : []),
				content
			],
			beginButton: new Button({ text: controller.getText(record ? "save" : "create"), type: "Emphasized", press: () => save() }),
			endButton: new Button({ text: controller.getText("cancel"), press: leave }),
			escapeHandler: (promise) => { promise.reject(); leave(); },
			afterClose: () => dialog.destroy()
		});
		controller.getView().addDependent(dialog);
		dialog.addStyleClass(controller.getOwnerComponent().getContentDensityClass());
		try {
			await form.start({ record, presets });
			dialog.open();
		} catch (error) {
			dialog.destroy();
			controller.showError(error);
		}
	};
});
