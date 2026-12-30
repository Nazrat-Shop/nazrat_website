import { bindings, defineConfig } from "cf/config";

/**
 * Secret-like files were detected but not read or migrated: .dev.vars, .dev.vars.example, .env.example, dist\server\.dev.vars. Only `secrets.required` entries are migrated.
 * @see https://developers.cloudflare.com/workers/configuration/secrets/
 */

export default defineConfig({
	worker: {
		name: "nazrat-storefront",
		compatibilityDate: "2026-12-28",
		compatibilityFlags: [
			"nodejs_compat",
		],
		entrypoint: "@astrojs/cloudflare/entrypoints/server",
		placement: {
			mode: "smart",
		},
		observability: {
			enabled: true,
		},
		assets: {
			notFoundHandling: "404-page",
			runWorkerFirst: [
				"/",
				"/_image",
				"/_server-islands/*",
				"/account",
				"/account/*",
				"/admin",
				"/admin/*",
				"/api/*",
				"/blog",
				"/blog/*",
				"/checkout",
				"/checkout/*",
				"/collections",
				"/collections/*",
				"/feeds/*",
				"/products",
				"/products/*",
				"/robots.txt",
				"/sitemap.xml",
				"/track-order",
				"/wishlist",
			],
		},
		domains: [
			"shopnazrat.com",
			"www.shopnazrat.com",
		],
		env: {
			PUBLIC_BRAND_NAME: bindings.text("NAZRAT"),
			PUBLIC_SITE_URL: bindings.text("https://shopnazrat.com"),
			PUBLIC_WHATSAPP_NUMBER: bindings.text("8801700000000"),
			PUBLIC_CONTACT_PHONE: bindings.text("+8801895706191"),
			PUBLIC_SUPPORT_EMAIL: bindings.text("care@shopnazrat.com"),
			PUBLIC_ORDERS_EMAIL: bindings.text("orders@shopnazrat.com"),
			PUBLIC_FACEBOOK_URL: bindings.text("https://facebook.com/shopnazrat"),
			PUBLIC_INSTAGRAM_URL: bindings.text("https://instagram.com/shopnazrat"),
			PUBLIC_TIKTOK_URL: bindings.text("https://tiktok.com/@shopnazrat"),
			PUBLIC_STORE_ADDRESS: bindings.text("Narayanganj & Dhaka, Bangladesh"),
			PUBLIC_COMPLAINT_OFFICER_NAME: bindings.text("Nazmul Hasan Nihal"),
			PUBLIC_COMPLAINT_OFFICER_PHONE: bindings.text("+8801895706191"),
			PUBLIC_COMPLAINT_OFFICER_EMAIL: bindings.text("care@shopnazrat.com"),
			PUBLIC_SHIPPING_DHAKA_METRO: bindings.text("80"),
			PUBLIC_SHIPPING_DHAKA_SUB: bindings.text("120"),
			PUBLIC_SHIPPING_OUTSIDE_DHAKA: bindings.text("150"),
			PUBLIC_FREE_DELIVERY_THRESHOLD: bindings.text("3000"),
			PUBLIC_PREPAID_INCENTIVE_LABEL: bindings.text("Free Satin Scrunchie on bKash Prepayment"),
			PUBLIC_DEFAULT_ORIGIN_COUNTRY: bindings.text("Bangladesh"),
			PUBLIC_BKASH_DAILY_LIMIT_BDT: bindings.text("30000"),
			PUBLIC_BKASH_MONTHLY_LIMIT_BDT: bindings.text("500000"),
			PUBLIC_ENABLE_CLIENT_ROUTER: bindings.text("true"),
			PUBLIC_SUPABASE_URL: bindings.text("https://hnehrjejdpnmbhsjkhot.supabase.co"),
			PUBLIC_GTM_ID: bindings.text("GTM-MXL6CVBR"),
			PUBLIC_POSTHOG_HOST: bindings.text("https://us.i.posthog.com"),
			BKASH_MODE: bindings.text("manual_trx"),
			NAGAD_MODE: bindings.text("disabled"),
			ABANDONED_CART_ENGINE: bindings.text("resend"),
			MARKETING_EMAIL_PROVIDER: bindings.text("none"),
			ASSETS: bindings.assets(),
		},
	},
});
