/**
 * Labels for the change history: the kinds of change, the fields that are shown and the words for
 * stored codes. Data only. A table or field that is not listed here is never shown.
 */
export const MARKET_NAME: Record<string, string> = {
  /* i18n */
  GB: 'Great Britain',
  NI: 'Northern Ireland',
  EU: 'European Union',
};

export const CHANGE_KINDS = {
  /* i18n */
  product: 'Product details',
  formula: 'Formula',
  pif: 'PIF content and status',
  document: 'Documents',
  responsible_person: 'Responsible Persons',
  team: 'Users and roles',
  organisation: 'Business details',
} as const;
export type ChangeKind = keyof typeof CHANGE_KINDS;

export const TABLE_KIND: Record<string, ChangeKind> = {
  products: 'product',
  product_formulations: 'formula',
  ingredients: 'formula',
  pif_records: 'pif',
  pif_sections: 'pif',
  pif_documents: 'document',
  responsible_persons: 'responsible_person',
  organisation_members: 'team',
  organisations: 'organisation',
};

/** The fields shown, with their labels. A change to any other column is not listed. */
export const FIELDS: Record<string, Record<string, string>> = {
  products: {
    /* i18n */
    name: 'Product name',
    brand: 'Brand',
    category: 'Category',
    product_type: 'Product type',
    intended_purpose: 'Intended purpose and use',
    description: 'Product description',
    archived_at: 'Archived',
  },
  product_formulations: {
    /* i18n */
    version_label: 'Version label',
    notes: 'Notes on the formula',
    status: 'Formula status',
  },
  ingredients: {
    /* i18n */
    inci_name: 'INCI name',
    trade_name: 'Trade name',
    cas_no: 'CAS number',
    concentration_value: 'Concentration',
    concentration_unit: 'Concentration unit',
    concentration_original: 'Concentration as supplied',
    function: 'Function',
    supplier_name: 'Supplier',
  },
  pif_records: {
    /* i18n */
    lifecycle_status: 'PIF status',
    documentation_status: 'Documentation status',
    cpsr_status: 'CPSR status',
  },
  pif_sections: {
    /* i18n */
    name: 'Product name',
    brand: 'Brand',
    category: 'Category',
    product_type: 'Product type',
    intended_purpose: 'Intended purpose and use',
    description: 'Product description',
    responsible_person_id: 'Responsible Person',
    manufacturer_name: 'Manufacturer',
    manufacturer_address: 'Manufacturer address',
    manufacturer_country: 'Manufacturer country',
    notification_reference: 'Notification reference',
    notification_system: 'Notification system',
    formulation_id: 'Formulation version',
    formula_notes: 'Notes on the formula',
    method: 'Method of manufacture',
    manufacturing_site: 'Manufacturing site',
    gmp_statement: 'Statement on Good Manufacturing Practice',
    gmp_standard: 'GMP standard followed',
    safety_notes: 'Notes on the safety documentation',
    claim_categories: 'Claim categories',
    claims: 'Product claims',
    animal_testing_statement: 'Animal testing information',
    declarations_notes: 'Other declarations',
  },
  pif_documents: {
    /* i18n */
    status: 'File status',
    deletion_requested_at: 'Deletion request',
    cpsr_signed_declaration: 'CPSR declaration',
    source_type: 'Source',
    source_name: 'Source name',
    source_reference: 'Source reference',
    ai_excluded: 'Excluded from AI',
  },
  responsible_persons: {
    /* i18n */
    name: 'Name',
    address: 'Address',
    country: 'Country',
    email: 'E-mail',
    phone: 'Phone',
    market_scope: 'Markets',
    archived_at: 'Archived',
  },
  organisation_members: {
    /* i18n */
    role: 'Role',
  },
  organisations: {
    /* i18n */
    name: 'Business name',
    legal_name: 'Legal name',
    company_number: 'Company number',
    address_line1: 'Address line 1',
    address_line2: 'Address line 2',
    city: 'Town or city',
    postcode: 'Postcode',
    region: 'Region',
    country: 'Country',
    billing_country: 'Billing country',
    customer_type: 'Customer type',
    vat_number: 'VAT number',
  },
};

/** Words for stored codes. */
export const WORDS: Record<string, Record<string, string>> = {
  lifecycle_status: {
    /* i18n */
    draft: 'Draft',
    generated: 'Generated',
    archived: 'Archived',
  },
  documentation_status: {
    /* i18n */
    incomplete: 'Incomplete PIF',
    documentation_supplied: 'All required documentation supplied',
  },
  cpsr_status: {
    /* i18n */
    missing: 'Professional CPSR missing',
    uploaded_pending_declaration: 'CPSR uploaded, not yet declared as signed',
    uploaded_declared_signed: 'CPSR uploaded and declared as signed',
  },
  status: {
    /* i18n */
    quarantined: 'Checking',
    available: 'Available',
    rejected: 'Rejected',
    integrity_failed: 'Withheld',
    draft: 'Draft',
    locked: 'Locked',
  },
  source_type: {
    /* i18n */
    safety_assessor: 'Safety assessor',
    manufacturer: 'Manufacturer',
    supplier: 'Supplier',
    laboratory: 'Laboratory',
    customer: 'My business',
    other: 'Other',
  },
  role: {
    /* i18n */
    owner: 'Owner',
    admin: 'Admin',
    editor: 'Editor',
    viewer: 'Viewer',
  },
  customer_type: {
    /* i18n */
    consumer: 'Consumer',
    business: 'Business',
  },
};
