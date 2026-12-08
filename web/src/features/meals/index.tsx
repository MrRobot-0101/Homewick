import { Navigate, Route, Routes } from 'react-router-dom';
import { useAuth } from '../../lib/auth';
import { CookMode } from './CookMode';
import { InventoryPage } from './InventoryPage';
import { PeoplePage } from './PeoplePage';
import { PlanPage } from './PlanPage';
import { RecipeDetail } from './RecipeDetail';
import { RecipesPage } from './RecipesPage';
import { ShoppingPage } from './ShoppingPage';
import './meals.css';

/**
 * Meals: the weekly plan, the recipe library, what is in the kitchen, the shopping it all adds up
 * to, and who eats what. Wall displays get the plan (and can open a recipe) but none of the rest.
 */
export default function MealsFeature() {
  const { isDisplay } = useAuth();
  return (
    <Routes>
      <Route index element={<PlanPage />} />
      <Route path="recipes" element={<RecipesPage />} />
      <Route path="recipes/:id" element={<RecipeDetail />} />
      <Route path="recipes/:id/cook" element={<CookMode />} />
      <Route path="inventory" element={<InventoryPage />} />
      <Route path="shopping" element={<ShoppingPage />} />
      {!isDisplay && <Route path="people" element={<PeoplePage />} />}
      <Route path="*" element={<Navigate to="/meals" replace />} />
    </Routes>
  );
}
