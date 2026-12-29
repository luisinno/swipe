/* ==========================================================================
   Swipe — Plans & Future Subscription Readiness (0 € today, no active billing)
   ========================================================================== */

export const BILLING_ENABLED = false;

export const PLANS = [
  {
    id: 'free',
    name: 'Swipe',
    badge: 'Actual',
    priceLabel: 'Activo',
    priceSublabel: 'Disponible ahora',
    isCurrentDefault: true,
    billingActive: false,
    ctaLabel: 'Activo',
    features: [
      'Feed diario en formato corto con fuentes verificadas',
      'Control transparente de tu algoritmo (modos, pesos, temas y bloqueos)',
      'Voz natural en español con Gemini y sincronía palabra a palabra',
      'Noticias guardadas e instalación PWA en iPhone y ordenador'
    ]
  },
  {
    id: 'pro',
    name: 'Próximamente',
    badge: 'En camino',
    priceLabel: 'En camino',
    priceSublabel: 'Funciones futuras en desarrollo',
    isCurrentDefault: false,
    billingActive: false,
    ctaLabel: 'Próximamente',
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
