/* ==========================================================================
   Swipe — Plans & Future Subscription Readiness (0 € today, no active billing)
   ========================================================================== */

export const BILLING_ENABLED = false;

export const PLANS = [
  {
    id: 'free',
    name: 'Plan Gratuito',
    badge: 'Actual',
    priceLabel: '0 €/mes',
    priceSublabel: 'Gratis hoy · Sin tarjeta',
    isCurrentDefault: true,
    billingActive: false,
    ctaLabel: 'Plan activo',
    features: [
      'Feed diario en formato corto con fuentes verificadas',
      'Control transparente de tu algoritmo (modos, pesos, temas y bloqueos)',
      'Voz en off en español integrada gratis en tu navegador',
      'Noticias guardadas e instalación PWA en iPhone y ordenador'
    ]
  },
  {
    id: 'pro',
    name: 'Plan Pro',
    badge: 'Próximamente',
    priceLabel: 'Próximamente',
    priceSublabel: 'Sin pagos activos ni tarjeta todavía',
    isCurrentDefault: false,
    billingActive: false,
    ctaLabel: 'Próximamente · Sin pagos activos',
    features: [
      'Sincronización multi-dispositivo y colecciones avanzadas de guardados',
      'Resúmenes ampliados a la carta y exportación de notas de estudio',
      'Voces neuronales premium y resúmenes matutinos personalizados',
      'Alertas temáticas inteligentes en tus áreas prioritarias'
    ]
  }
];

export function getPlanCatalog() {
  return PLANS;
}

export function getPlanById(planId) {
  return PLANS.find((plan) => plan.id === planId) || PLANS[0];
}

export function getUserPlanSummary(profile) {
  const planId = profile?.plan === 'pro' ? 'pro' : 'free';
  const plan = getPlanById(planId);
  return {
    id: plan.id,
    name: plan.name,
    status: profile?.plan_status || 'active',
    priceLabel: plan.priceLabel,
    billingEnabled: BILLING_ENABLED
  };
}
