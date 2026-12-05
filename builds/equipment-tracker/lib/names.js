'use strict';
// How an item is named in messages and email subjects.
//
// The blueprint writes "NW-0004 MacBook Pro 14" and "NW-0001 MacBook Pro 14" (model only, make Apple) but
// "NW-0003 Dell 27 monitor" (make and model). Rule: the model alone names the item, unless the model starts
// with a digit (a size such as "27 monitor"), in which case the make goes in front.
function itemName(item) {
  const model = String(item.model || '').trim();
  if (!model) return String(item.make || '').trim();
  return /^\d/.test(model) ? `${String(item.make || '').trim()} ${model}`.trim() : model;
}

// "NW-0004 MacBook Pro 14"
const itemLabel = (item) => `${item.tag} ${itemName(item)}`;

// R3: "Collect 2 items from Jo Park first: NW-0002 MacBook Air 13, NW-0003 Dell 27 monitor."
function collectFirstMessage(person, items) {
  const n = items.length;
  return `Collect ${n} item${n === 1 ? '' : 's'} from ${person.name} first: ${items.map(itemLabel).join(', ')}.`;
}

module.exports = { itemName, itemLabel, collectFirstMessage };
