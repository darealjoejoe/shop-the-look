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
}

export interface Look {
  summary: string;
  currency: string;
  total: number;
  items: LookItem[];
}
