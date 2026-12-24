sap.ui.define(["lease/ui/base/CompanyWindow", "lease/ui/base/api", "lease/ui/model/assign", "sap/ui/core/routing/HashChanger"], (openCompanyWindow, api, assign, HashChanger) => {
	"use strict";

	const ALL = "all";
	const here = () => HashChanger.getInstance().getHash();

	/**
	 * For controllers of pages that show records of one or more company codes. Each page and each list keeps its own choice until the user signs out, in
	 * `session>/selection/<page>`: "all", or a list of ids. People with one company code are never asked. The page shows the choice with `CompanySelection`.
	 */
	return {
		/** The name the choice is kept under, or null when the page always shows everything. */
		companyPage() { return null; },
		/** Pages that show all company codes until someone narrows them. */
		startsWithAll() { return false; },

		hasSeveralCompanies() { return this.getSession().getProperty("/companyCodes").length > 1; },

		/** "all", a list of ids, or undefined when nothing was chosen yet. Company codes the user lost meanwhile are left out. */
		chosenCompanies() {
			const { selection, companyCodes } = this.getSession().getData();
			const chosen = selection[this.companyPage()];
			if (!Array.isArray(chosen)) return chosen;
			const ids = chosen.filter((id) => companyCodes.some((c) => c.id === id));
			return ids.length ? ids : undefined;
		},
		keepCompanies(chosen, page = this.companyPage()) {
			const session = this.getSession();
			session.setProperty("/selection", { ...session.getProperty("/selection"), [page]: chosen });
		},

		/** The ids to ask the server for, or null for all this user may see. When all chosen ones were lost, the server finds nothing for them. */
		companyIds() {
			const kept = this.companyPage() && this.hasSeveralCompanies() ? this.getSession().getProperty("/selection")[this.companyPage()] : null;
			return Array.isArray(kept) ? this.chosenCompanies() ?? kept : null;
		},
		companyQuery(more = {}) {
			const query = new URLSearchParams(more);
			const ids = this.companyIds();
			if (ids) query.set("companyCodeIds", ids.join(","));
			return query;
		},

		/** Asks. Returns true with a choice, null after Cancel, and undefined when another page or another question came meanwhile. */
		async askCompanies() {
			const [place, component] = [here(), this.getOwnerComponent()];
			component.companyQuestion = (component.companyQuestion || 0) + 1;
			const question = component.companyQuestion;
			const session = this.getSession();
			try {
				// Company codes may have been added since this user signed in.
				const { companyCodes } = await this.holdPage(() => api.get("api/me"));
				if (here() !== place || question !== component.companyQuestion) return undefined;
				assign(session, { companyCodes });
			} catch (error) {
				this.showError(error);
				return null;
			}
			if (!this.hasSeveralCompanies()) return true;
			const chosen = await openCompanyWindow(this, {
				several: true, selected: this.chosenCompanies(), items: session.getProperty("/companyCodes").map(({ id, code, name }) => ({ key: id, text: `${code} – ${name}` }))
			});
			if (!chosen) return chosen;
			this.keepCompanies(chosen);
			return true;
		},

		/**
		 * Before a page loads. The menu always asks; everything else that leads to the page uses its last choice.
		 * Returns whether the page can load. Someone who closes the first question goes to the start page.
		 */
		async readyCompanies() {
			const component = this.getOwnerComponent();
			const page = this.companyPage();
			const isFromMenu = Boolean(page) && component.menuPage === page;
			component.menuPage = null;
			if (!page || !this.hasSeveralCompanies()) return true;
			const chosen = this.chosenCompanies();
			if (!chosen && this.startsWithAll()) this.keepCompanies(ALL);
			else if (!chosen || isFromMenu) {
				const answer = await this.askCompanies();
				if (answer === undefined) return false;
				if (!answer && !chosen) {
					this.getRouter().navTo("home", {}, true);
					return false;
				}
			}
			return true;
		},

		async onChangeCompanies() { if (await this.askCompanies()) this.load(); }
	};
});
