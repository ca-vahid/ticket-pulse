/**
 * QA 12-01 #1: the Subcategory field is always there when the workspace has
 * subcategories at all. It used to appear only after a category was chosen,
 * so a workspace looked as if it had none. Shared by the ticket page and the
 * new-ticket form.
 *
 *   - no subcategory anywhere in the tree  → no field (as before)
 *   - no category chosen                    → disabled, "Pick a category first"
 *   - a category with no subcategories      → disabled, "No subcategories"
 *   - a category with subcategories         → the list
 */
export const PICK_CATEGORY_FIRST = 'Pick a category first';
export const NO_SUBCATEGORIES = 'No subcategories';

export function treeHasSubcategories(tree) {
  return (Array.isArray(tree) ? tree : []).some((c) => Array.isArray(c?.subcategories) && c.subcategories.length > 0);
}

export function subcategoryFieldState(tree, categoryId) {
  const list = Array.isArray(tree) ? tree : [];
  const picked = categoryId !== null && categoryId !== undefined && categoryId !== '';
  const chosen = picked ? list.find((c) => String(c?.id) === String(categoryId)) || null : null;
  const subcategories = Array.isArray(chosen?.subcategories) ? chosen.subcategories : [];
  const show = subcategories.length > 0 || treeHasSubcategories(list);
  let emptyLabel = null;
  if (!picked) emptyLabel = PICK_CATEGORY_FIRST;
  else if (subcategories.length === 0) emptyLabel = NO_SUBCATEGORIES;
  return { show, subcategories, disabled: subcategories.length === 0, emptyLabel };
}
