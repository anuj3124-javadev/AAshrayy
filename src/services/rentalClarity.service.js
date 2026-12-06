/**
 * Aashray Rental Clarity Service
 * Computes transparent estimated initial move-in costs without inventing missing prices,
 * and evaluates informational listing completeness (distinct from verification).
 */

export function parseJsonArray(value) {
  if (!value) return [];
  if (Array.isArray(value)) return value;
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  return [];
}

export function computeRentalClarity(property) {
  const firstMonthRent = Number(property.rent_amount || 0);
  const securityDeposit =
    property.security_deposit !== null && property.security_deposit !== undefined
      ? Number(property.security_deposit)
      : null;
  const brokerage =
    property.brokerage_charges !== null && property.brokerage_charges !== undefined
      ? Number(property.brokerage_charges)
      : null;
  const maintenanceMonthly =
    property.maintenance_amount !== null && property.maintenance_amount !== undefined
      ? Number(property.maintenance_amount)
      : null;

  const additionalUpfront = parseJsonArray(property.additional_upfront_charges)
    .filter((item) => item && item.label && Number(item.amount) > 0)
    .map((item) => ({
      label: String(item.label).trim(),
      amount: Number(item.amount),
    }));

  const includedItems = [{ label: "First Month's Rent", amount: firstMonthRent }];
  const unknownItems = [];

  let total = firstMonthRent;

  if (securityDeposit !== null && securityDeposit >= 0) {
    includedItems.push({ label: 'Refundable Security Deposit', amount: securityDeposit });
    total += securityDeposit;
  } else {
    unknownItems.push('Security deposit (not specified)');
  }

  if (brokerage !== null && brokerage > 0) {
    includedItems.push({ label: 'Brokerage Charges', amount: brokerage });
    total += brokerage;
  } else if (brokerage === 0) {
    includedItems.push({ label: 'Brokerage Charges', amount: 0 });
  } else {
    unknownItems.push('Brokerage charges (not disclosed by lister)');
  }

  for (const extra of additionalUpfront) {
    includedItems.push({ label: extra.label, amount: extra.amount });
    total += extra.amount;
  }

  const recurringOrUtilityNotes = [];
  if (maintenanceMonthly !== null && maintenanceMonthly > 0) {
    recurringOrUtilityNotes.push({
      label: 'Monthly Maintenance',
      value: `₹${maintenanceMonthly.toLocaleString('en-IN')}/month (recurring, not added to upfront estimate)`,
    });
  } else if (maintenanceMonthly === 0) {
    recurringOrUtilityNotes.push({ label: 'Monthly Maintenance', value: 'Included / Nil' });
  } else {
    unknownItems.push('Monthly maintenance charges (unknown)');
  }

  if (property.electricity_arrangement) {
    recurringOrUtilityNotes.push({
      label: 'Electricity',
      value: property.electricity_arrangement,
    });
  } else {
    unknownItems.push('Electricity arrangement (not specified)');
  }

  if (property.water_charges) {
    recurringOrUtilityNotes.push({
      label: 'Water Charges',
      value: property.water_charges,
    });
  } else {
    unknownItems.push('Water charges (not specified)');
  }

  return {
    estimated_initial_cost: total,
    included_items: includedItems,
    recurring_or_utility_notes: recurringOrUtilityNotes,
    unknown_items: unknownItems,
    has_unknown_items: unknownItems.length > 0,
    disclaimer:
      "Estimated initial move-in cost includes only explicitly disclosed upfront amounts (first month's rent, security deposit, disclosed brokerage, and any upfront fees added by the owner). Ongoing monthly maintenance, electricity, and water bills are listed separately and not assumed upfront. Confirm final terms before paying.",
  };
}

export function computeListingCompleteness(property, imagesCount = 0) {
  const amenities = parseJsonArray(property.amenities);
  const checks = [
    {
      key: 'photos',
      done: Number(imagesCount) >= 3,
      suggestion: 'Add at least 3 genuine property photographs',
    },
    {
      key: 'deposit',
      done:
        property.security_deposit !== null &&
        property.security_deposit !== undefined &&
        Number(property.security_deposit) >= 0,
      suggestion: 'Add the security deposit amount',
    },
    {
      key: 'amenities',
      done: amenities.length >= 3,
      suggestion: 'Complete property amenities (select 3+)',
    },
    {
      key: 'availability',
      done: property.freshness_status === 'fresh',
      suggestion: 'Confirm current availability status',
    },
    {
      key: 'description',
      done: String(property.description || '').trim().length >= 80,
      suggestion: 'Add a detailed property description (80+ characters)',
    },
    {
      key: 'clarity',
      done:
        property.brokerage_charges !== null &&
        property.brokerage_charges !== undefined &&
        Boolean(property.electricity_arrangement) &&
        Boolean(property.water_charges),
      suggestion: 'Specify brokerage, electricity, and water details for Rental Clarity',
    },
  ];

  const completed = checks.filter((c) => c.done).length;
  const total = checks.length;
  return {
    score_percent: Math.round((completed / total) * 100),
    completed_count: completed,
    total_count: total,
    missing_suggestions: checks.filter((c) => !c.done).map((c) => c.suggestion),
    disclaimer: 'Listing completeness helps tenants evaluate your home and does not imply verification.',
  };
}
