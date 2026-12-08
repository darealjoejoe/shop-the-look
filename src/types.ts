export interface LookItem {
  category: string;
  name: string;
  description: string;
  color: string;
  brand: string;
  match: "exact" | "similar";
  price: number;
  currency: string;
  retailer: string;
  url: string;
  /** Where the item is in the photo, as % of width and height. Missing on older looks. */
  x?: number;
  y?: number;
}

export interface Look {
  summary: string;
  currency: string;
  total: number;
  items: LookItem[];
}
