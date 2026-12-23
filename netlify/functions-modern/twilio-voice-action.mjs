import { withLambda } from '@netlify/aws-lambda-compat';
import legacy from '../functions/twilio-voice-action.js';

export default withLambda(legacy.handler);
