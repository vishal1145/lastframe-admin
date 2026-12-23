// One shape for every error answer: { error: 'machine_code', message: 'what a person reads' }.
export const fail = (res, status, error, message) => res.status(status).json({ error, message })

export const notSetUp = (res) => fail(res, 503, 'admin_not_set_up', 'No admin yet. Run: npm run admin:set')
