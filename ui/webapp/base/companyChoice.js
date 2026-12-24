sap.ui.define(["lease/ui/base/CompanyWindow", "lease/ui/base/api", "sap/m/MessageBox", "sap/ui/core/routing/HashChanger", "sap/ui/core/routing/History"], (openCompanyWindow, api, MessageBox, HashChanger, History) => {
	"use strict";

	const here = () => HashChanger.getInstance().getHash();

	/**
	 * The company code a transaction is for, asked before it starts.
	 * @param {string} resource the records to make; the server says where this user may
	 * @param {string} [given] a company code from the address, taken when the user may use it
	 * @returns {Promise} its entry { key, text }; null when closed, or when there is none; undefined when another page was opened meanwhile
	 */
	async function chooseCompany(controller, resource, given) {
		const place = here();
		let items;
		try {
			({ items } = await controller.holdPage(() => api.get(`api/options/${resource}/companyCodeId`)));
		} catch (error) {
			controller.showError(error);
			return null;
		}
		if (here() !== place) return undefined;
		const known = given && items.find(({ key }) => String(key) === given);
		if (known) return known;
		if (!items.length) {
			MessageBox.information(controller.getText("noCompanyHere"), { closeOnNavigation: false });
			return null;
		}
		if (items.length === 1) return items[0];
		const chosen = await openCompanyWindow(controller, { items });
		return chosen ? items.find(({ key }) => key === chosen) : chosen;
	}

	/**
	 * The same for a page opened with "new" in its address. The choice belongs there, so that loading the page again keeps it.
	 * @returns {Promise} the entry, or undefined when the page has nothing to do: the address changes, or the user went back
	 */
	async function companyOfNew(controller, { resource, route, query = {} }) {
		const company = await chooseCompany(controller, resource, query.companyCode);
		if (company === undefined || (company && String(company.key) === query.companyCode)) return company;
		if (company) controller.getRouter().navTo(route, { id: "new", "?query": { ...query, companyCode: company.key } }, true);
		else if (History.getInstance().getPreviousHash() === undefined) controller.getRouter().navTo("list", { resource }, true);
		else window.history.go(-1);
		return undefined;
	}

	return { chooseCompany, companyOfNew };
});
