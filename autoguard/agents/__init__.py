from .monitoring_agent import run_monitoring_agent
from .spending_agent import run_spending_agent
from .recommendation_agent import run_recommendation_agent


def run_all_agents():
    return {
        "monitoring": run_monitoring_agent(),
        "spending": run_spending_agent(),
        "recommendation": run_recommendation_agent(),
    }
