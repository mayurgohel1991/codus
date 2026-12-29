const keystone = require('keystone');
const claude = require('../claude');
const HTTPError = require('./util/error');

const Category = keystone.list('Category');
const Problem = keystone.list('Problem');

// Every hint costs money, so limit how many each user can request. Counts are kept in memory: they
// reset when the engine restarts, and aren't shared between processes.
const HINTS_PER_HOUR = 20;
const HOUR = 60 * 60 * 1000;
const recentHints = new Map(); // user id -> timestamps of hints requested in the last hour

function takeHint(userId) {
  const now = Date.now();
  recentHints.forEach((times, id) => {
    const recent = times.filter(t => now - t < HOUR);
    if (recent.length) recentHints.set(id, recent);
    else recentHints.delete(id);
  });

  const times = recentHints.get(userId) || [];
  if (times.length >= HINTS_PER_HOUR) return false;
  recentHints.set(userId, [...times, now]);
  return true;
}


module.exports.post = async function postHint(req, res) {
  try {
    const { code, error } = req.body;
    if (typeof code !== 'string') throw new HTTPError(400, 'Code is required');
    if (code.length > 10000) throw new HTTPError(413, 'Code must not be more than 10kb in size');
    if (error && typeof error !== 'string') throw new HTTPError(400, 'Error must be a string');

    const category = await Category.model
      .findOne()
      .where('name').equals(req.params.category);
    if (!category) throw new HTTPError(404, `Category '${req.params.category}' was not found`);

    const problem = await Problem.model
      .findOne()
      .where('category').equals(category._id)
      .where('name').equals(req.params.problem);
    if (!problem) throw new HTTPError(404, `Problem '${req.params.category}/${req.params.problem}' was not found`);

    if (!takeHint(req.user.sub)) throw new HTTPError(429, `You can only ask for ${HINTS_PER_HOUR} hints per hour`);

    const hint = await claude.getHint({
      problem,
      code,
      error: error && error.slice(0, 5000), // Stack traces can be very long
    });
    res.json({ data: { hint } });
  } catch (e) {
    if (e instanceof HTTPError) {
      e.handle(res);
    } else if (e instanceof claude.RateLimitError) {
      new HTTPError(503, 'Hints are busy right now, try again in a minute').handle(res);
    } else {
      console.error('Failed to get hint:', e.message); // eslint-disable-line no-console
      new HTTPError(502, 'Could not get a hint right now').handle(res);
    }
  }
};
