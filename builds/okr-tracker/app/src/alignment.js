'use strict';
// Alignment view (section 9, screen 6; R6): each company objective with the
// team objectives that support it, then team objectives that support none.
// Alignment is shown only; it does not feed team progress into company progress.

/**
 * view: a cycle view ({ company: [objective views], teams: [{ id, name, objectives }] }).
 * Returns { groups: [{ objective, supporters: [{ team, objective }] }], unaligned: [{ team, objective }] }.
 */
function alignmentGroups(view) {
  const companyIds = new Set(view.company.map((o) => o.id));
  const byCompany = new Map(view.company.map((o) => [o.id, []]));
  const unaligned = [];
  for (const t of view.teams) {
    for (const o of t.objectives) {
      const entry = { team: { id: t.id, name: t.name }, objective: o };
      if (o.alignedToId && companyIds.has(o.alignedToId)) byCompany.get(o.alignedToId).push(entry);
      else unaligned.push(entry);
    }
  }
  return {
    groups: view.company.map((o) => ({ objective: o, supporters: byCompany.get(o.id) })),
    unaligned,
  };
}

module.exports = { alignmentGroups };
