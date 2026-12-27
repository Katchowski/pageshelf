function catalog(rows, {q='', category='', sort='recent', starred=false}={}) {
  const fold = s => s.normalize('NFC').toLowerCase();
  const terms = fold(q).trim().split(/\s+/);
  const result = rows.filter(item => {
    if (starred && !item.starred) return false;
    if (category && fold(item.category) !== fold(category)) return false;
    const text = fold([item.title, item.filename, item.category].join(' '));
    return terms.every(term => text.includes(term));
  });
  const order = new Intl.Collator(undefined, {numeric:true, sensitivity:'accent'});
  return result.sort((a,b) => {
    if (sort === 'category') {
      const left=fold(a.category), right=fold(b.category);
      // Natural order considers e.g. Week 1 and Week 01 equal. Keep distinct groups intact.
      if (left!==right) return order.compare(left,right) || (left<right ? -1 : 1);
      return order.compare(a.title,b.title);
    }
    if (sort === 'title') return order.compare(a.title,b.title);
    if (sort === 'oldest') return a.created - b.created;
    return b.created - a.created;
  });
}
if (typeof module !== 'undefined') module.exports = catalog;
