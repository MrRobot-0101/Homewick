import { Navigate, Route, Routes, useNavigate } from 'react-router-dom';
import { useAuth } from '../../lib/auth';
import { Button, EmptyState, Page } from '../../ui';
import { BudgetPage } from './BudgetPage';
import { ContractsPage } from './ContractsPage';
import { CostDetailPage } from './CostDetailPage';
import { CostsPage } from './CostsPage';
import { ForecastPage } from './ForecastPage';
import { GoalDetailPage } from './GoalDetailPage';
import { GoalsPage } from './GoalsPage';
import { OverviewPage } from './OverviewPage';
import { SharedPage } from './SharedPage';
import { SubscriptionsPage } from './SubscriptionsPage';
import { UpcomingPage } from './UpcomingPage';
import './money.css';

/**
 * Money — the household's finances: the joint budget, what is about to leave the account,
 * subscriptions, price rises, shared expenses, savings goals, running costs and the year ahead.
 * For the grown-ups only: children and the wall display get a friendly note, and the server
 * refuses them anyway.
 */
export default function MoneyFeature() {
  const { isAdult } = useAuth();
  const navigate = useNavigate();
  if (!isAdult) {
    return (
      <Page title="Money" className="money">
        <EmptyState
          icon="🐷"
          title="This bit is for the grown-ups"
          body="Bills, budgets and savings live here. Nothing you need to worry about!"
          action={
            <Button variant="primary" onClick={() => navigate('/')}>
              Back to Today
            </Button>
          }
        />
      </Page>
    );
  }
  return (
    <Routes>
      <Route index element={<OverviewPage />} />
      <Route path="budget" element={<BudgetPage />} />
      <Route path="upcoming" element={<UpcomingPage />} />
      <Route path="costs" element={<CostsPage />} />
      <Route path="costs/:ref" element={<CostDetailPage />} />
      <Route path="subscriptions" element={<SubscriptionsPage />} />
      <Route path="contracts" element={<ContractsPage />} />
      <Route path="shared" element={<SharedPage />} />
      <Route path="goals" element={<GoalsPage />} />
      <Route path="goals/:id" element={<GoalDetailPage />} />
      <Route path="forecast" element={<ForecastPage />} />
      <Route path="*" element={<Navigate to="/money" replace />} />
    </Routes>
  );
}
