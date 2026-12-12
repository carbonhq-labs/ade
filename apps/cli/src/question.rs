use carbon_proto::{QuestionAnswer, QuestionRequest, Request, Response};
use clap::Args;

#[derive(Args)]
pub struct Questions {
    /// The session, as printed by `carbon session ls`.
    session_id: String,
}

#[derive(Args)]
pub struct Answer {
    /// The session that asked, as printed by `carbon session ls`.
    session_id: String,
    /// The card's `requestId`, as `carbon session questions` prints it.
    request_id: String,
    /// `N=VALUE`: question N's answer, counting from 1. VALUE is an option's
    /// label, several labels joined by commas where the question allows that,
    /// or your own words. Repeat for each question; one left out is skipped.
    #[arg(long = "answer", value_name = "N=VALUE", value_parser = parse_answer, required_unless_present = "skip")]
    answers: Vec<QuestionAnswer>,
    /// Answer none of the questions. The agent is told nobody answered.
    #[arg(long, conflicts_with = "answers")]
    skip: bool,
}

fn parse_answer(raw: &str) -> Result<QuestionAnswer, String> {
    let (n, answer) = raw.split_once('=').ok_or("write each answer as N=VALUE, like 1=Tabs")?;
    let question = n.trim().parse::<u32>().map_err(|_| format!("{n:?} is not a question number: write N=VALUE, like 1=Tabs"))?;
    Ok(QuestionAnswer { question, answer: answer.to_owned() })
}

/// Prints a session's open questions as JSON. Permission prompts are not listed.
pub fn list(args: Questions) -> Result<(), String> {
    let request = QuestionRequest::List { session_id: args.session_id, from_session_id: super::parent_session_id() };
    print(super::send(Request::Question(request))?)
}

/// Answers one question card in another session, as the session that started it or delegated it a task, or from a terminal.
pub fn answer(args: Answer) -> Result<(), String> {
    let request = QuestionRequest::Answer {
        session_id: args.session_id,
        request_id: args.request_id,
        answers: args.answers,
        from_session_id: super::parent_session_id(),
    };
    match super::send(Request::Question(request))? {
        Response::Questions { .. } => {
            println!("Answered.");
            Ok(())
        }
        Response::Error { message } => Err(message),
        other => Err(super::unexpected(other)),
    }
}

fn print(response: Response) -> Result<(), String> {
    match response {
        Response::Questions { data } => {
            println!("{}", serde_json::to_string_pretty(&data).map_err(|error| error.to_string())?);
            Ok(())
        }
        Response::Error { message } => Err(message),
        other => Err(super::unexpected(other)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_answer_splits_at_the_first_equals_sign() {
        assert_eq!(parse_answer("2=a=b").unwrap(), QuestionAnswer { question: 2, answer: "a=b".into() });
        assert_eq!(parse_answer(" 1 =Tabs").unwrap(), QuestionAnswer { question: 1, answer: "Tabs".into() });
        assert!(parse_answer("Tabs").is_err());
        assert!(parse_answer("first=Tabs").is_err());
    }
}
