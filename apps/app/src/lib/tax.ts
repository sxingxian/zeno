import { browserCountry, receiptTaxName, taxLabel, taxName, type TaxName } from '@zeno/core';
import { usePublicPlans } from './plans';

/** Where this person is: Cloudflare's view of their connection, else the browser's time zone. */
export function useCountry(): string | null {
  const plans = usePublicPlans();
  return plans?.country ?? browserCountry();
}

/** Local name for sales tax ("GST", "VAT", "sales tax"…). */
export function useTaxName(): TaxName {
  return taxName(useCountry());
}

/** Name of the tax on a receipt: by its currency when clear, else where the person is. */
export function useReceiptTax(currency: string | null | undefined): { name: TaxName; label: string } {
  const name = receiptTaxName(currency, useCountry());
  return { name, label: taxLabel(name) };
}

/** How Zeno's own prices are described: GST is charged in Singapore; elsewhere, whatever applies. */
export function priceTaxNote(name: TaxName, country: string | null): string {
  return country === 'SG' || (!country && name === 'GST')
    ? 'GST included'
    : `including any ${name} that applies`;
}
